/** Message and context attributes of `ai` calls, shared by the Vercel AI channel subscriber and the eve instrumentation. */

import { GEN_AI_INPUT_MESSAGES, GEN_AI_SYSTEM_INSTRUCTIONS } from '@sentry/conventions/attributes';
import type { SpanAttributes } from '@sentry/core';
import { isObjectLike, isPlainObject, stringify } from '@sentry/core';
import { BLOB_SUBSTITUTE } from '../../ai/core/utils';
import { asString } from './util';

/** One string attribute per context key, as `<keyBase>.<key>`. */
export function getContextAttributes(context: unknown, keyBase: string): SpanAttributes {
  const attributes: SpanAttributes = {};
  if (!isObjectLike(context)) {
    return attributes;
  }
  for (const [key, value] of Object.entries(context)) {
    const attributeValue = stringify(value);
    if (value !== null && attributeValue !== undefined) {
      attributes[`${keyBase}.${key}`] = attributeValue;
    }
  }
  return attributes;
}

/** Maps a Vercel AI finish reason to the OTel `gen_ai.output.messages` form (`tool-calls` → `tool_call`). */
function normalizeFinishReason(finishReason: string | undefined): string {
  return finishReason === 'tool-calls' ? 'tool_call' : (finishReason ?? 'stop');
}

export function buildOutputMessages(
  parts: Array<Record<string, unknown>>,
  finishReason: string | undefined,
): string | undefined {
  if (!parts.length) {
    return undefined;
  }
  return stringify([{ role: 'assistant', parts, finish_reason: normalizeFinishReason(finishReason) }]);
}

function toolCallPart(toolCall: Record<string, unknown>): Record<string, unknown> {
  const args = toolCall.input ?? toolCall.args;
  return {
    type: 'tool_call',
    id: asString(toolCall.toolCallId),
    name: asString(toolCall.toolName),
    arguments: typeof args === 'string' ? args : stringify(args ?? {}),
  };
}

export function partsFromContent(content: unknown[]): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  for (const item of content) {
    if (!isObjectLike(item)) {
      continue;
    }
    if (item.type === 'text' && typeof item.text === 'string') {
      parts.push({ type: 'text', content: item.text });
    } else if (item.type === 'tool-call') {
      parts.push(toolCallPart(item));
    }
  }
  return parts;
}

export function partsFromTextAndToolCalls(text: unknown, toolCalls: unknown): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  if (typeof text === 'string' && text.length) {
    parts.push({ type: 'text', content: text });
  }
  if (Array.isArray(toolCalls)) {
    for (const toolCall of toolCalls) {
      if (isObjectLike(toolCall)) {
        parts.push(toolCallPart(toolCall));
      }
    }
  }
  return parts;
}

/** `ai` >= 7.0.163 replaces inputs with empty values when `recordInputs` is false. */
export function isStrippedInput(input: unknown): boolean {
  return (
    input === undefined ||
    input === '' ||
    (Array.isArray(input) && !input.length) ||
    (isPlainObject(input) && !Object.keys(input).length)
  );
}

/** The `ai` SDK accepts the system prompt as `string | SystemModelMessage | SystemModelMessage[]`. */
export function getSystemInstructionParts(instructions: unknown): { type: 'text'; content: string }[] {
  const messages = Array.isArray(instructions) ? instructions : [instructions];
  return messages.flatMap(message => {
    const content = asString(isObjectLike(message) ? message.content : message);
    return content ? [{ type: 'text' as const, content }] : [];
  });
}

export function buildInputMessageAttributes(
  event: Record<string, unknown>,
): Record<string, string | number | undefined> {
  const attributes: Record<string, string | number | undefined> = {};

  // `ai` >= 7 forbids system messages in `messages`/`prompt` and exposes the system prompt as a
  // separate `instructions` field. The OTel path lifts the system message out of the prompt into
  // `gen_ai.system_instructions` as `[{ type: 'text', content }]`; mirror that shape here.
  const instructions = getSystemInstructionParts(event.instructions);
  if (instructions.length) {
    attributes[GEN_AI_SYSTEM_INSTRUCTIONS] = stringify(instructions);
  }

  // The AI SDK start events extend `StandardizedPrompt`; messages live on `messages`, otherwise the
  // simpler `prompt` field is used.
  const messages = event.messages ?? event.prompt;
  if (!isStrippedInput(messages)) {
    attributes[GEN_AI_INPUT_MESSAGES] = stringify(messages);
  }

  return attributes;
}

/** `state` can hold file parts, which keep their place without their bytes. */
export function toDecideState(state: unknown): unknown {
  return Array.isArray(state)
    ? state.map(part =>
        isObjectLike(part) && part.type === 'file' && isInlineFileData(part.data)
          ? { ...part, data: BLOB_SUBSTITUTE }
          : part,
      )
    : state;
}

/**
 * Bytes or base64, as opposed to a URL, a provider reference or inline text. Like the AI SDK, an `http(s)`
 * string counts as a URL.
 */
function isInlineFileData(data: unknown): boolean {
  if (typeof data === 'string') {
    return !/^https?:\/\//i.test(data);
  }
  return data instanceof Uint8Array || data instanceof ArrayBuffer || (isObjectLike(data) && data.type === 'data');
}
