import { isObjectLike, stringify } from '@sentry/core';
import {
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
} from '@sentry/conventions/attributes';
import { asNumber, BLOB_SUBSTITUTE, getTokenUsageAttributes } from '../core/utils';
import type { ClaudeAgentSdkQueryParams, ClaudeAgentSdkUsage } from './types';

export interface TokenCounts {
  input?: number;
  output?: number;
  cacheCreation?: number;
  cacheRead?: number;
  reasoning?: number;
}

/** Anthropic counts cache reads and writes apart from `input_tokens`; ours include them. */
export function countsFromUsage(usage: ClaudeAgentSdkUsage | undefined): TokenCounts {
  if (!isObjectLike(usage)) {
    return {};
  }
  const input = asNumber(usage.input_tokens);
  const cacheCreation = asNumber(usage.cache_creation_input_tokens);
  const cacheRead = asNumber(usage.cache_read_input_tokens);
  return {
    input: input === undefined ? undefined : input + (cacheCreation ?? 0) + (cacheRead ?? 0),
    output: asNumber(usage.output_tokens),
    cacheCreation,
    cacheRead,
  };
}

/** Usage attributes, with no total when the output count is unknown, since it would equal the input. */
export function getUsageAttributes(counts: TokenCounts): Record<string, number> {
  const { [GEN_AI_USAGE_TOTAL_TOKENS]: total, ...attributes } = getTokenUsageAttributes(
    counts.input,
    counts.output,
    counts.cacheCreation,
    counts.cacheRead,
  );
  if (counts.output !== undefined && total !== undefined) {
    attributes[GEN_AI_USAGE_TOTAL_TOKENS] = total;
  }
  if (counts.reasoning) {
    attributes[GEN_AI_USAGE_REASONING_OUTPUT_TOKENS] = counts.reasoning;
  }
  return attributes;
}

/**
 * The `tool_response` of a hook as a string, without file data: Read returns images and PDFs as `base64`, and MCP tools
 * return media as `data` next to its type, or as a resource `blob`.
 */
export function stringifyToolResponse(response: unknown): string {
  if (typeof response === 'string') {
    return response;
  }
  return JSON.stringify(response, function (this: Record<string, unknown>, key: string, value: unknown) {
    const isFileData =
      key === 'base64' || key === 'blob' || (key === 'data' && (this.mimeType || this.media_type) !== undefined);
    return isFileData && typeof value === 'string' ? BLOB_SUBSTITUTE : value;
  });
}

export function getTextContent(content: unknown): string | undefined {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  let text: string | undefined;
  for (const block of content) {
    if (isObjectLike(block) && block.type === 'text' && typeof block.text === 'string') {
      text = (text ?? '') + block.text;
    }
  }
  return text;
}

/**
 * The prompt and system prompt of a `query()` call. A streamed prompt (an async iterable) is not read,
 * because that would consume it. Only the first turn answers the prompt.
 */
export function getInputAttributes(
  params: ClaudeAgentSdkQueryParams,
  withPrompt: boolean,
): Record<string, string | undefined> {
  const attributes: Record<string, string | undefined> = {};
  if (withPrompt && typeof params.prompt === 'string') {
    attributes[GEN_AI_INPUT_MESSAGES] = stringify([
      { role: 'user', parts: [{ type: 'text', content: params.prompt }] },
    ]);
  }
  const systemPrompts = getSystemPrompts(params.options?.systemPrompt);
  if (systemPrompts.length) {
    attributes[GEN_AI_SYSTEM_INSTRUCTIONS] = stringify(systemPrompts.map(content => ({ type: 'text', content })));
  }
  return attributes;
}

// A string, an array of strings, `{ type: 'custom', prompt }` around either, or `{ type: 'preset', append? }`, where
// only `append` is the app's.
function getSystemPrompts(systemPrompt: unknown): string[] {
  if (typeof systemPrompt === 'string') {
    return systemPrompt ? [systemPrompt] : [];
  }
  if (Array.isArray(systemPrompt)) {
    return systemPrompt.filter((part): part is string => typeof part === 'string' && part.length > 0);
  }
  if (isObjectLike(systemPrompt)) {
    return getSystemPrompts(systemPrompt.type === 'custom' ? systemPrompt.prompt : systemPrompt.append);
  }
  return [];
}
