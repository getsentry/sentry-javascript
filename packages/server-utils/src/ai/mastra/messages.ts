import { isPlainObject, stringify } from '@sentry/core';

export function serialize(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return typeof value === 'string' ? value : stringify(value);
}

/** AI SDK v5 wraps a tool result as `{ type: 'json' | 'text' | ..., value }`. */
function toolResponse(output: unknown): unknown {
  return isPlainObject(output) && typeof output.type === 'string' && 'value' in output ? output.value : output;
}

function messageParts(content: unknown): Array<Record<string, unknown>> | undefined {
  if (typeof content === 'string') {
    return [{ type: 'text', content }];
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const parts: Array<Record<string, unknown>> = [];
  for (const part of content) {
    if (!isPlainObject(part)) {
      return undefined;
    }
    if ((part.type === 'text' || part.type === 'reasoning') && typeof part.text === 'string') {
      parts.push({ type: part.type, content: part.text });
    } else if (part.type === 'tool-call' && typeof part.toolName === 'string') {
      parts.push({ type: 'tool_call', name: part.toolName, arguments: part.input ?? part.args });
    } else if (part.type === 'tool-result') {
      parts.push({ type: 'tool_call_response', response: toolResponse(part.output ?? part.result) });
    } else {
      return undefined;
    }
  }
  return parts;
}

export function inputMessages(input: unknown): string | undefined {
  if (typeof input === 'string') {
    return stringify([{ role: 'user', parts: messageParts(input) }]);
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
    const parts = messageParts(message.content);
    if (!parts) {
      return serialize(input);
    }
    normalized.push({ role: message.role, parts });
  }
  return stringify(normalized);
}

export function outputMessages(output: unknown): string | undefined {
  if (typeof output === 'string') {
    return stringify([{ role: 'assistant', parts: messageParts(output) }]);
  }
  if (!output || typeof output !== 'object') {
    return serialize(output);
  }

  // Preserve the original record if normalization would discard files, structured data or unfamiliar parts.
  for (const [key, value] of Object.entries(output)) {
    if (
      value != null &&
      !(Array.isArray(value) && !value.length) &&
      !['text', 'reasoning', 'reasoningText', 'toolCalls', 'warnings'].includes(key)
    ) {
      return serialize(output);
    }
  }
  const parts: Array<Record<string, unknown>> = [];
  // Mastra puts the summary in reasoningText. Its reasoning array can contain only metadata.
  if ('reasoningText' in output && typeof output.reasoningText === 'string' && output.reasoningText) {
    parts.push({ type: 'reasoning', content: output.reasoningText });
  } else if ('reasoning' in output && typeof output.reasoning === 'string' && output.reasoning) {
    parts.push({ type: 'reasoning', content: output.reasoning });
  }
  if ('toolCalls' in output && output.toolCalls != null) {
    if (!Array.isArray(output.toolCalls)) {
      return serialize(output);
    }
    for (const call of output.toolCalls) {
      if (!isPlainObject(call) || typeof call.toolName !== 'string') {
        return serialize(output);
      }
      parts.push({ type: 'tool_call', name: call.toolName, arguments: call.args ?? call.input });
    }
  }
  if ('text' in output && output.text != null) {
    if (typeof output.text !== 'string') {
      return serialize(output);
    }
    if (output.text) {
      parts.push({ type: 'text', content: output.text });
    }
  }
  return parts.length ? stringify([{ role: 'assistant', parts }]) : serialize(output);
}
