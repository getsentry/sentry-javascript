import { GEN_AI_COST_TOTAL_TOKENS, GEN_AI_OUTPUT_MESSAGES } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { isObjectLike } from '@sentry/core';
import { getTokenUsageAttributes } from '../core/utils';
import { addTokensToSpan } from '../../integrations/vercel-ai/util';
import { getProviderMetadataAttributes } from '../vercel-ai';
import { buildOutputMessages, partsFromContent } from '../../integrations/vercel-ai/messages';
import type { EveContentPart, EveSpanStatus, EveUsage } from './types';

export function getUsageAttributes(usage: EveUsage | undefined, providerMetadata?: unknown): Record<string, number> {
  const attributes: Record<string, number> = getTokenUsageAttributes(
    usage?.inputTokens,
    usage?.outputTokens,
    usage?.inputTokenDetails?.cacheWriteTokens,
    usage?.inputTokenDetails?.cacheReadTokens,
  );
  if (typeof usage?.costUsd === 'number') {
    attributes[GEN_AI_COST_TOTAL_TOKENS] = usage.costUsd;
  }
  for (const [key, value] of Object.entries(getProviderMetadataAttributes(providerMetadata))) {
    if (typeof value === 'number') {
      attributes[key] = value;
    }
  }
  return attributes;
}

export function addUsage(span: Span, usage: Record<string, number>): void {
  for (const [attribute, value] of Object.entries(usage)) {
    addTokensToSpan(span, attribute, value);
  }
}

/** eve's content parts in the shape of `ai`'s, so the output matches the Vercel AI spans'. */
export function setModelOutput(span: Span, content: readonly EveContentPart[], finishReason: string | undefined): void {
  const parts = partsFromContent(
    content.map(part => (part.type === 'tool-call' ? { ...part, toolCallId: part.callId } : part)),
  );
  const outputMessages = buildOutputMessages(parts, finishReason);
  if (outputMessages) {
    span.setAttribute(GEN_AI_OUTPUT_MESSAGES, outputMessages);
  }
}

/** The span status of an eve outcome. eve cancelling a turn is not an error event. */
export function getOutcomeStatus(outcome: string, error?: unknown): EveSpanStatus {
  if (isTurnCancellation(error)) {
    return 'cancelled';
  }
  if (outcome === 'failed' || outcome === 'interrupted' || outcome === 'abandoned') {
    return 'internal_error';
  }
  return outcome === 'cancelled' ? 'cancelled' : 'ok';
}

/** Like eve's own check: a `TurnCancelledError` anywhere in the error's `cause` chain. */
export function isTurnCancellation(error: unknown): boolean {
  const seen = new Set<unknown>();
  for (let current = error; isObjectLike(current) && !seen.has(current); current = current.cause) {
    seen.add(current);
    if (current.name === 'TurnCancelledError') {
      return true;
    }
  }
  return false;
}

/**
 * eve sends a failed call's error as an `Error`, as its `ErrorInfo` when a channel runs a tool directly, or as the
 * call's output when it has no error.
 */
export function toError(error: unknown): Error | undefined {
  if (error === undefined || error === null || error instanceof Error) {
    return error ?? undefined;
  }
  if (!isObjectLike(error)) {
    return new Error(String(error));
  }
  const result = new Error(typeof error.message === 'string' ? error.message : 'eve tool call failed');
  if (typeof error.name === 'string') {
    result.name = error.name;
  }
  return result;
}
