import {
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
} from '@sentry/conventions/attributes';
import type { Span } from '../../types/span';
import { extractSystemInstructions, getTruncatedJsonString } from '../ai/utils';
import { stringify } from '../../utils/string';
import type { CohereResponse } from './types';

/**
 * Normalize Cohere chat messages into a uniform shape for recording.
 * Cohere's v2 API uses `messages` (OpenAI-compatible), v1 uses `message` + `chatHistory`.
 */
export function messagesFromParams(params: Record<string, unknown>): unknown[] {
  // v2: messages array (OpenAI-compat)
  if (Array.isArray(params.messages)) {
    return params.messages as unknown[];
  }

  // v1: single string `message` + optional `chatHistory`
  const history = Array.isArray(params.chatHistory) ? (params.chatHistory as unknown[]) : [];
  if (typeof params.message === 'string') {
    return [...history, { role: 'USER', message: params.message }];
  }

  return history;
}

/**
 * Set span attributes for the input messages, pulling out system instructions.
 */
export function setMessagesAttribute(span: Span, messages: unknown[], enableTruncation: boolean): void {
  if (messages.length === 0) {
    return;
  }

  const { systemInstructions, filteredMessages } = extractSystemInstructions(messages);

  if (systemInstructions) {
    span.setAttributes({ [GEN_AI_SYSTEM_INSTRUCTIONS]: systemInstructions });
  }

  span.setAttributes({
    [GEN_AI_INPUT_MESSAGES]: enableTruncation ? getTruncatedJsonString(filteredMessages) : stringify(filteredMessages),
  });
}

type CohereMetaTokens = {
  input_tokens?: number;
  output_tokens?: number;
};

type CohereMeta = {
  tokens?: CohereMetaTokens;
  billed_units?: CohereMetaTokens;
};

/**
 * Set token usage attributes from a Cohere response's `meta` object.
 * Handles both v1 (`meta.tokens`) and v2 (`meta.billed_units`) shapes.
 */
export function setTokenUsageFromMeta(span: Span, response: CohereResponse): void {
  const meta = (response as { meta?: CohereMeta }).meta;
  if (!meta) {
    return;
  }

  // Prefer billed_units (v2) over tokens (v1) since they reflect actual billing
  const tokens = meta.billed_units ?? meta.tokens;
  if (!tokens) {
    return;
  }

  if (typeof tokens.input_tokens === 'number') {
    span.setAttribute(GEN_AI_USAGE_INPUT_TOKENS, tokens.input_tokens);
  }
  if (typeof tokens.output_tokens === 'number') {
    span.setAttribute(GEN_AI_USAGE_OUTPUT_TOKENS, tokens.output_tokens);
  }
}
