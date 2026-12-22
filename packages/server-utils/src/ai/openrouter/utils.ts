import type { Span, SpanAttributeValue } from '@sentry/core';
import { isObjectLike, stringify } from '@sentry/core';
import {
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_FREQUENCY_PENALTY,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_PRESENCE_PENALTY,
  GEN_AI_REQUEST_SEED,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_REQUEST_TOP_K,
  GEN_AI_REQUEST_TOP_P,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_REQUEST_STREAM_ATTRIBUTE } from '../core/gen-ai-attributes';
import type { GenAiOutputMessage } from '../core/utils';
import { extractSystemInstructions, getTokenUsageAttributes, setOutputMessagesAttribute } from '../core/utils';
import { contentToString } from '../mistral/utils';
import { OPENROUTER_ORIGIN, OPENROUTER_PROVIDER_NAME } from './constants';

/**
 * Reads the request body from the first argument of `chat.send`. The SDK nests the body under `chatRequest`, next to
 * the request headers.
 */
export function getChatRequest(args: unknown[] | undefined): Record<string, unknown> | undefined {
  const request = args?.[0];
  return isObjectLike(request) && isObjectLike(request.chatRequest) ? request.chatRequest : undefined;
}

/**
 * Reads the caller's signal from the SDK's request options. The SDK spreads `options` over `options.fetchOptions`, so
 * a top-level `signal` wins.
 */
export function getOpenRouterRequestSignal(requestOptions: unknown): AbortSignal | undefined {
  const options = requestOptions as { signal?: AbortSignal; fetchOptions?: { signal?: AbortSignal } } | undefined;
  return options?.signal ?? options?.fetchOptions?.signal;
}

/** Builds the span name. A request without a model leaves it out, as OpenRouter then picks the account default. */
export function getSpanName(operationName: string, attributes: Record<string, unknown>): string {
  const model = attributes[GEN_AI_REQUEST_MODEL];
  return typeof model === 'string' ? `${operationName} ${model}` : operationName;
}

/** Request attributes known when the span starts. Request fields are camelCase, as the SDK takes them. */
export function extractRequestAttributes(
  request: Record<string, unknown> | undefined,
  operationName: string,
  recordInputs: boolean,
): Record<string, SpanAttributeValue> {
  const attributes: Record<string, unknown> = {
    [GEN_AI_PROVIDER_NAME]: OPENROUTER_PROVIDER_NAME,
    [GEN_AI_OPERATION_NAME]: operationName,
    [SENTRY_ORIGIN]: OPENROUTER_ORIGIN,
    [GEN_AI_REQUEST_STREAM_ATTRIBUTE]: request?.stream === true,
  };

  if (!request) {
    return attributes as Record<string, SpanAttributeValue>;
  }

  if (typeof request.model === 'string') attributes[GEN_AI_REQUEST_MODEL] = request.model;
  if (typeof request.temperature === 'number') attributes[GEN_AI_REQUEST_TEMPERATURE] = request.temperature;
  if (typeof request.topP === 'number') attributes[GEN_AI_REQUEST_TOP_P] = request.topP;
  if (typeof request.topK === 'number') attributes[GEN_AI_REQUEST_TOP_K] = request.topK;
  const maxTokens = request.maxCompletionTokens ?? request.maxTokens;
  if (typeof maxTokens === 'number') attributes[GEN_AI_REQUEST_MAX_TOKENS] = maxTokens;
  if (typeof request.frequencyPenalty === 'number') {
    attributes[GEN_AI_REQUEST_FREQUENCY_PENALTY] = request.frequencyPenalty;
  }
  if (typeof request.presencePenalty === 'number') {
    attributes[GEN_AI_REQUEST_PRESENCE_PENALTY] = request.presencePenalty;
  }
  if (typeof request.seed === 'number') attributes[GEN_AI_REQUEST_SEED] = request.seed;

  if (recordInputs) {
    if (Array.isArray(request.tools) && request.tools.length > 0) {
      attributes[GEN_AI_TOOL_DEFINITIONS] = stringify(request.tools);
    }

    if (Array.isArray(request.messages) && request.messages.length > 0) {
      const { systemInstructions, filteredMessages } = extractSystemInstructions(request.messages);
      if (systemInstructions) {
        attributes[GEN_AI_SYSTEM_INSTRUCTIONS] = systemInstructions;
      }
      attributes[GEN_AI_INPUT_MESSAGES] = stringify(filteredMessages);
    }
  }

  return attributes as Record<string, SpanAttributeValue>;
}

/** Records a chat completion as the SDK returns it, with camelCase fields. */
export function addResponseAttributes(span: Span, result: unknown, recordOutputs: boolean): void {
  if (!isObjectLike(result)) {
    return;
  }

  const attrs: Record<string, SpanAttributeValue> = {};

  if (typeof result.id === 'string') attrs[GEN_AI_RESPONSE_ID] = result.id;
  if (typeof result.model === 'string') attrs[GEN_AI_RESPONSE_MODEL] = result.model;

  if (isObjectLike(result.usage)) {
    Object.assign(attrs, getUsageAttributes(result.usage));
  }

  const choices = Array.isArray(result.choices) ? result.choices.filter(isObjectLike) : [];

  const finishReasons = choices
    .map(choice => choice.finishReason)
    .filter((reason): reason is string => typeof reason === 'string');
  if (finishReasons.length > 0) {
    attrs[GEN_AI_RESPONSE_FINISH_REASONS] = JSON.stringify(finishReasons);
  }

  span.setAttributes(attrs);

  if (recordOutputs) {
    setOutputMessagesAttribute(span, choices.map(toOutputMessage));
  }
}

function toOutputMessage(choice: Record<string, unknown>): GenAiOutputMessage {
  const message = isObjectLike(choice.message) ? choice.message : undefined;
  // With audio output, the text of the answer is the audio transcript.
  const transcript = isObjectLike(message?.audio) ? message.audio.transcript : undefined;
  return {
    responseText: contentToString(message?.content) || (typeof transcript === 'string' ? transcript : ''),
    toolCalls: Array.isArray(message?.toolCalls) ? message.toolCalls : undefined,
    finishReason: typeof choice.finishReason === 'string' ? choice.finishReason : undefined,
  };
}

function getUsageAttributes(usage: Record<string, unknown>): Record<string, SpanAttributeValue> {
  const promptDetails = isObjectLike(usage.promptTokensDetails) ? usage.promptTokensDetails : {};
  const completionDetails = isObjectLike(usage.completionTokensDetails) ? usage.completionTokensDetails : {};

  const attrs: Record<string, SpanAttributeValue> = getTokenUsageAttributes(
    asNumber(usage.promptTokens),
    asNumber(usage.completionTokens),
    asNumber(promptDetails.cacheWriteTokens),
    asNumber(promptDetails.cachedTokens),
    asNumber(usage.totalTokens),
  );

  const reasoningTokens = asNumber(completionDetails.reasoningTokens);
  if (reasoningTokens !== undefined) {
    attrs[GEN_AI_USAGE_REASONING_OUTPUT_TOKENS] = reasoningTokens;
  }

  const cost = getTotalCost(usage);
  if (cost !== undefined) {
    attrs[GEN_AI_COST_TOTAL_TOKENS] = cost;
  }

  return attrs;
}

/**
 * The USD cost of the call. With a provider key of the user's own (BYOK), `cost` is only the OpenRouter fee and the
 * provider bills the inference itself, reported as `costDetails.upstreamInferenceCost`.
 */
function getTotalCost(usage: Record<string, unknown>): number | undefined {
  const cost = asNumber(usage.cost);
  if (cost === undefined || usage.isByok !== true) {
    return cost;
  }
  const upstreamCost = isObjectLike(usage.costDetails) ? asNumber(usage.costDetails.upstreamInferenceCost) : undefined;
  return cost + (upstreamCost ?? 0);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
