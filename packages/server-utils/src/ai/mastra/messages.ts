import { isPlainObject, stringify } from '@sentry/core';

type Part = Record<string, unknown>;

/** The fields that Mastra sets on the output of an agent or model span. */
const OUTPUT_KEYS = ['text', 'object', 'files', 'sources', 'reasoning', 'reasoningText', 'toolCalls', 'warnings'];

export function serialize(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return typeof value === 'string' ? value : stringify(value);
}

/** The bytes of a file never go into the attribute: only its kind, its MIME type and, for a URL, the URL. */
function mediaPart(data: unknown, mimeType: unknown, modality?: string): Part {
  const mime = typeof mimeType === 'string' ? mimeType : undefined;
  const media = { modality: modality ?? /^(image|audio|video)\//.exec(mime ?? '')?.[1], mime_type: mime };
  const url = data instanceof URL ? data.href : typeof data === 'string' ? data : undefined;
  if (url && /^[a-z][a-z\d+.-]*:/i.test(url) && !url.startsWith('data:')) {
    return { type: 'uri', ...media, uri: url };
  }
  return { type: 'blob', ...media, mime_type: mime ?? /^data:([^;,]+)/.exec(url ?? '')?.[1] };
}

/** AI SDK v5 wraps a tool result as `{ type: 'json' | 'text' | ..., value }`. */
function toolResponse(output: unknown): unknown {
  return isPlainObject(output) && typeof output.type === 'string' && 'value' in output ? output.value : output;
}

function messageParts(content: unknown, provider: string): Part[] | undefined {
  if (typeof content === 'string') {
    return [{ type: 'text', content }];
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const parts: Part[] = [];
  for (const part of content) {
    if (!isPlainObject(part) || typeof part.type !== 'string') {
      return undefined;
    }
    if ((part.type === 'text' || part.type === 'reasoning') && typeof part.text === 'string') {
      parts.push({ type: part.type, content: part.text });
    } else if (part.type === 'tool-call' && typeof part.toolName === 'string') {
      parts.push({ type: 'tool_call', name: part.toolName, arguments: part.input ?? part.args });
    } else if (part.type === 'tool-result') {
      parts.push({ type: 'tool_call_response', response: toolResponse(part.output ?? part.result) });
    } else if (part.type === 'image') {
      parts.push(mediaPart(part.image, part.mediaType ?? part.mimeType, 'image'));
    } else if (part.type === 'file') {
      parts.push(mediaPart(part.data, part.mediaType ?? part.mimeType));
    } else {
      parts.push({ ...part, type: `${provider}.${part.type}` });
    }
  }
  return parts;
}

/**
 * `provider` prefixes the type of a part that has no gen_ai part type, as the conventions require.
 */
export function inputMessages(input: unknown, provider = 'mastra'): string | undefined {
  if (typeof input === 'string') {
    return stringify([{ role: 'user', parts: messageParts(input, provider) }]);
  }
  let messages = input;
  if (input && typeof input === 'object' && 'messages' in input) {
    if (Object.keys(input).some(key => key !== 'messages')) {
      return serialize(input);
    }
    messages = input.messages;
  }
  if (!Array.isArray(messages)) {
    return serialize(input);
  }
  const normalized = [];
  for (const message of messages) {
    if (!isPlainObject(message) || typeof message.role !== 'string') {
      return serialize(input);
    }
    const parts = messageParts(message.content, provider);
    if (!parts) {
      return serialize(input);
    }
    normalized.push({ role: message.role, parts });
  }
  return stringify(normalized);
}

export function outputMessages(output: unknown, provider = 'mastra'): string | undefined {
  if (typeof output === 'string') {
    return stringify([{ role: 'assistant', parts: messageParts(output, provider) }]);
  }
  if (!output || typeof output !== 'object') {
    return serialize(output);
  }

  // A workflow returns its own record, which is not a chat reply.
  for (const [key, value] of Object.entries(output)) {
    if (value != null && !OUTPUT_KEYS.includes(key)) {
      return serialize(output);
    }
  }
  const record = output as Record<string, unknown>;
  const parts: Part[] = [];
  // Mastra puts the summary in reasoningText. Its reasoning array can contain only metadata.
  if (typeof record.reasoningText === 'string' && record.reasoningText) {
    parts.push({ type: 'reasoning', content: record.reasoningText });
  } else if (typeof record.reasoning === 'string' && record.reasoning) {
    parts.push({ type: 'reasoning', content: record.reasoning });
  }
  for (const call of Array.isArray(record.toolCalls) ? record.toolCalls : []) {
    if (isPlainObject(call) && typeof call.toolName === 'string') {
      parts.push({ type: 'tool_call', name: call.toolName, arguments: call.args ?? call.input });
    }
  }
  if (typeof record.text === 'string' && record.text) {
    parts.push({ type: 'text', content: record.text });
  } else if (record.object != null) {
    parts.push({ type: 'text', content: serialize(record.object) });
  }
  for (const file of Array.isArray(record.files) ? record.files : []) {
    if (!file || typeof file !== 'object') {
      continue;
    }
    // A file chunk keeps its data in `payload`. A generated file has it at the top level.
    const data: Record<string, unknown> = isPlainObject(file) && isPlainObject(file.payload) ? file.payload : file;
    parts.push(mediaPart(data.data ?? data.base64, data.mimeType ?? data.mediaType));
  }
  for (const source of Array.isArray(record.sources) ? record.sources : []) {
    if (isPlainObject(source) && isPlainObject(source.payload)) {
      const { providerMetadata: _, ...fields } = source.payload;
      parts.push({ ...fields, type: `${provider}.source` });
    }
  }
  return parts.length ? stringify([{ role: 'assistant', parts }]) : serialize(output);
}
