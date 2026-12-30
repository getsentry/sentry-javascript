import { isObjectLike } from '@sentry/core';
import type { GenAiMessage, GenAiMessagePart } from '../types';
import { OPENROUTER_PROVIDER_NAME } from './constants';

type Item = Record<string, unknown>;
type Part = Record<string, unknown> & { type: string };

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Inline data is replaced by its type, as the conventions require. */
function mediaPart(value: unknown, modality: string, fallbackMimeType?: string): Part {
  if (typeof value === 'string' && /^https?:/.test(value)) {
    return { type: 'uri', modality, uri: value };
  }
  const mimeType = /^data:([^;,]+)/.exec(text(value))?.[1] ?? fallbackMimeType;
  return mimeType ? { type: 'blob', modality, mime_type: mimeType } : { type: 'blob', modality };
}

function contentPart(part: Item): Part {
  switch (part.type) {
    case 'input_text':
    case 'output_text':
      return { type: 'text', content: text(part.text) };
    case 'refusal':
      return { type: 'text', content: text(part.refusal) };
    case 'input_image': {
      const fileId = part.fileId;
      return typeof fileId === 'string'
        ? { type: 'file', modality: 'image', file_id: fileId }
        : mediaPart(part.imageUrl, 'image');
    }
    case 'input_file': {
      const fileId = part.fileId;
      return typeof fileId === 'string'
        ? { type: 'file', modality: 'document', file_id: fileId }
        : mediaPart(part.fileUrl ?? part.fileData, 'document');
    }
    case 'input_audio': {
      const audio = part.inputAudio;
      const format = isObjectLike(audio) ? text(audio.format) : '';
      return mediaPart(undefined, 'audio', format ? `audio/${format}` : undefined);
    }
    case 'input_video':
      return mediaPart(part.videoUrl, 'video');
    default:
      return toGenericPart(part);
  }
}

/**
 * Fields that hold inline data, such as the screenshot of `openrouter:browser_use`. Items the SDK does not parse keep
 * the API's snake_case keys.
 */
const INLINE_DATA_FIELDS = [
  'imageB64',
  'image_b64',
  'screenshotB64',
  'screenshot_b64',
  'encryptedContent',
  'encrypted_content',
];
const MAX_DEPTH = 10;

/**
 * Drops inline data at any depth, for example under the `additionalProperties` of older SDK versions, and base64 data
 * URLs in any field, such as the frames of a `video_read_call_output`.
 */
function withoutInlineData(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.map(item => withoutInlineData(item, depth + 1));
  }
  if (!isObjectLike(value)) {
    return typeof value === 'string' && /^data:[^,]*;base64,/.test(value) ? undefined : value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !INLINE_DATA_FIELDS.includes(key))
      .map(([key, item]) => [key, withoutInlineData(item, depth + 1)]),
  );
}

/**
 * The SDK returns an item or part it does not know as `{ type: 'UNKNOWN', isUnknown: true, raw }`, with the item as the
 * API sent it in `raw`.
 */
function unwrap(item: Item): Item {
  return item.isUnknown === true && isObjectLike(item.raw) ? item.raw : item;
}

/** A part the conventions don't define keeps its fields, with a type prefixed by the provider name. */
function toGenericPart(item: Item): Part {
  const { type, ...fields } = item;
  // OpenRouter's own server tools already name the provider, as in `openrouter:browser_use`.
  const name = text(type).replace(/^openrouter:/, '') || 'unknown';
  return { type: `${OPENROUTER_PROVIDER_NAME}.${name}`, ...(withoutInlineData(fields) as Item) };
}

function contentParts(content: unknown): Part[] {
  if (typeof content === 'string') {
    return [{ type: 'text', content }];
  }
  return Array.isArray(content) ? content.filter(isObjectLike).map(part => contentPart(unwrap(part))) : [];
}

function reasoningPart(item: Item): Part {
  const content = [item.summary, item.content]
    .flatMap(list => (Array.isArray(list) ? list.filter(isObjectLike) : []))
    .map(part => text(part.text))
    .filter(Boolean)
    .join('\n');
  return content ? { type: 'reasoning', content } : { type: 'reasoning' };
}

/** Custom tools take free-form `input` instead of JSON `arguments`. */
function toolCallPart(item: Item): Part {
  return {
    type: 'tool_call',
    id: item.callId,
    name: item.name,
    arguments: item.type === 'custom_tool_call' ? item.input : item.arguments,
  };
}

/** The part of an item that is not a message, such as a tool call, reasoning or a server tool call. */
function itemPart(item: Item): Part {
  // A failed image generation has an `error` and no image.
  if (item.status === 'failed') {
    return toGenericPart(item);
  }
  switch (item.type) {
    case 'function_call':
    case 'custom_tool_call':
      return toolCallPart(item);
    case 'function_call_output':
    case 'custom_tool_call_output':
      return {
        type: 'tool_call_response',
        id: item.callId,
        // A tool can return content parts, such as a screenshot.
        result: Array.isArray(item.output) ? contentParts(item.output) : item.output,
      };
    case 'reasoning':
      return reasoningPart(item);
    case 'image_generation_call': {
      const format = item.outputFormat;
      return mediaPart(undefined, 'image', typeof format === 'string' ? `image/${format}` : undefined);
    }
    // `result` holds the URL of the image or its data.
    case 'openrouter:image_generation':
      return mediaPart(item.imageUrl ?? item.result, 'image');
    case 'compaction':
      return { type: 'compaction' };
    default:
      return toGenericPart(item);
  }
}

function itemRole(item: Item): GenAiMessage['role'] {
  if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
    return 'tool';
  }
  return 'assistant';
}

const ROLES = ['user', 'assistant', 'system', 'tool'];

/** The `input` of a Responses API request, a string or a list of items, as `gen_ai.input.messages`. */
export function toResponsesInputMessages(input: unknown): GenAiMessage[] {
  if (typeof input === 'string') {
    return [{ role: 'user', parts: [{ type: 'text', content: input }] }];
  }
  if (!Array.isArray(input)) {
    return [];
  }
  return input
    .filter(isObjectLike)
    .map(unwrap)
    .map(item => {
      // A message from another agent, which can hold images.
      if (item.type === 'agent_message') {
        return { role: 'assistant', parts: contentParts(item.content) as GenAiMessagePart[] };
      }
      if (typeof item.role === 'string' && (item.type === undefined || item.type === 'message')) {
        const role = ROLES.includes(item.role) ? item.role : item.role === 'developer' ? 'system' : 'user';
        return { role: role as GenAiMessage['role'], parts: contentParts(item.content) as GenAiMessagePart[] };
      }
      return { role: itemRole(item), parts: [itemPart(item)] as GenAiMessagePart[] };
    });
}

/** The output items of a Responses API response as the parts of one assistant message, in the order of the items. */
export function toResponsesOutputParts(output: unknown[]): Part[] {
  return output
    .filter(isObjectLike)
    .map(unwrap)
    .flatMap(item => (item.type === 'message' ? contentParts(item.content) : [itemPart(item)]));
}
