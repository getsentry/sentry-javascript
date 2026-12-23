import { isObjectLike } from '@sentry/core';
import type { GenAiMessage, GenAiMessagePart } from '../types';
import { OPENROUTER_PROVIDER_NAME } from './constants';

type Item = Record<string, unknown>;
type Part = Record<string, unknown> & { type: string };

/** Request items are written in camelCase, but the API's snake_case keys also reach the SDK unchanged. */
function field(item: Item, camelCase: string, snakeCase: string): unknown {
  return item[camelCase] ?? item[snakeCase];
}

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
      const fileId = field(part, 'fileId', 'file_id');
      return typeof fileId === 'string'
        ? { type: 'file', modality: 'image', file_id: fileId }
        : mediaPart(field(part, 'imageUrl', 'image_url'), 'image');
    }
    case 'input_file': {
      const fileId = field(part, 'fileId', 'file_id');
      return typeof fileId === 'string'
        ? { type: 'file', modality: 'document', file_id: fileId }
        : mediaPart(field(part, 'fileUrl', 'file_url') ?? field(part, 'fileData', 'file_data'), 'document');
    }
    case 'input_audio': {
      const audio = field(part, 'inputAudio', 'input_audio');
      const format = isObjectLike(audio) ? text(audio.format) : '';
      return mediaPart(undefined, 'audio', format ? `audio/${format}` : undefined);
    }
    case 'input_video':
      return mediaPart(field(part, 'videoUrl', 'video_url'), 'video');
    default:
      return toGenericPart(part);
  }
}

/** A part the conventions don't define keeps its fields, with a type prefixed by the provider name. */
function toGenericPart(item: Item): Part {
  const { type, ...fields } = item;
  return { type: `${OPENROUTER_PROVIDER_NAME}.${text(type) || 'unknown'}`, ...fields };
}

function contentParts(content: unknown): Part[] {
  if (typeof content === 'string') {
    return [{ type: 'text', content }];
  }
  return Array.isArray(content) ? content.filter(isObjectLike).map(contentPart) : [];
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
    id: field(item, 'callId', 'call_id'),
    name: item.name,
    arguments: item.type === 'custom_tool_call' ? item.input : item.arguments,
  };
}

/** The part of an item that is not a message, such as a tool call, reasoning or a server tool call. */
function itemPart(item: Item): Part {
  switch (item.type) {
    case 'function_call':
    case 'custom_tool_call':
      return toolCallPart(item);
    case 'function_call_output':
    case 'custom_tool_call_output':
      return { type: 'tool_call_response', id: field(item, 'callId', 'call_id'), result: item.output };
    case 'reasoning':
      return reasoningPart(item);
    case 'image_generation_call': {
      const format = field(item, 'outputFormat', 'output_format');
      return mediaPart(undefined, 'image', typeof format === 'string' ? `image/${format}` : undefined);
    }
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
  return input.filter(isObjectLike).map(item => {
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
    .flatMap(item => (item.type === 'message' ? contentParts(item.content) : [itemPart(item)]));
}
