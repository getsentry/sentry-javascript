import type { Span, SpanAttributeValue } from '@sentry/core';
import { isObjectLike, stringify } from '@sentry/core';
import {
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OUTPUT_MESSAGES,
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
import { getEvaluationInputMessages, getEvaluationOutputMessages } from '../core/decide';
import {
  GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE,
  GEN_AI_REQUEST_ENCODING_FORMAT_ATTRIBUTE,
  GEN_AI_REQUEST_STREAM_ATTRIBUTE,
} from '../core/gen-ai-attributes';
import type { GenAiOutputMessage } from '../core/utils';
import { contentToString } from '../core/message-content';
import {
  extractSystemInstructions,
  getErrorStatus,
  getTokenUsageAttributes,
  mapObjectValues,
  setOutputMessagesAttribute,
} from '../core/utils';
import { OPENROUTER_ORIGIN, OPENROUTER_PROVIDER_NAME } from './constants';
import { withoutInlineMedia } from './media';
import { toResponsesInputMessages, toResponsesOutputParts } from './responses-messages';

/**
 * Reads the request body from the first argument of an SDK method. The SDK nests the body under a key such as
 * `chatRequest`, next to the request headers.
 */
export function getRequestBody(args: unknown[] | undefined, keys: string[]): Record<string, unknown> | undefined {
  const request = args?.[0];
  if (!isObjectLike(request)) {
    return undefined;
  }
  return keys.map(key => request[key]).find(isObjectLike);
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
  const maxTokens = request.maxCompletionTokens ?? request.maxTokens ?? request.maxOutputTokens;
  if (typeof maxTokens === 'number') attributes[GEN_AI_REQUEST_MAX_TOKENS] = maxTokens;
  if (typeof request.frequencyPenalty === 'number') {
    attributes[GEN_AI_REQUEST_FREQUENCY_PENALTY] = request.frequencyPenalty;
  }
  if (typeof request.presencePenalty === 'number') {
    attributes[GEN_AI_REQUEST_PRESENCE_PENALTY] = request.presencePenalty;
  }
  if (typeof request.seed === 'number') attributes[GEN_AI_REQUEST_SEED] = request.seed;

  if (operationName === 'embeddings') {
    Object.assign(attributes, getEmbeddingsAttributes(request, recordInputs));
  } else if (operationName === 'decide') {
    if (recordInputs) {
      attributes[GEN_AI_INPUT_MESSAGES] = getEvaluationInputMessages({
        state: withoutInlineMedia(request.state),
        questions: withoutInlineMedia(
          isObjectLike(request.questions) ? mapObjectValues(request.questions, toWireQuestion) : request.questions,
        ),
      });
    }
  } else if (recordInputs) {
    if (Array.isArray(request.tools) && request.tools.length > 0) {
      attributes[GEN_AI_TOOL_DEFINITIONS] = stringify(request.tools);
    }

    // The Responses API takes `input`, as a string or a list of items, and its system prompt as `instructions`.
    const isResponses = request.messages === undefined && request.input !== undefined;
    const messages = isResponses ? (Array.isArray(request.input) ? request.input : [request.input]) : request.messages;
    const instructions: unknown[] =
      typeof request.instructions === 'string' && request.instructions
        ? [{ type: 'text', content: request.instructions }]
        : [];
    if (Array.isArray(messages) && messages.length > 0) {
      const { systemInstructions, filteredMessages } = extractSystemInstructions(messages);
      if (systemInstructions) {
        instructions.push(...(JSON.parse(systemInstructions) as unknown[]));
      }
      const inputMessages = isResponses
        ? toResponsesInputMessages(typeof request.input === 'string' ? request.input : filteredMessages)
        : filteredMessages;
      attributes[GEN_AI_INPUT_MESSAGES] = stringify(inputMessages);
    }
    if (instructions.length > 0) {
      attributes[GEN_AI_SYSTEM_INSTRUCTIONS] = JSON.stringify(instructions);
    }
  }

  return attributes as Record<string, SpanAttributeValue>;
}

function getEmbeddingsAttributes(request: Record<string, unknown>, recordInputs: boolean): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  if (typeof request.dimensions === 'number') attributes[GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE] = request.dimensions;
  if (typeof request.encodingFormat === 'string') {
    attributes[GEN_AI_REQUEST_ENCODING_FORMAT_ATTRIBUTE] = request.encodingFormat;
  }
  const { input } = request;
  if (recordInputs && input != null && input !== '' && !(Array.isArray(input) && input.length === 0)) {
    attributes[GEN_AI_EMBEDDINGS_INPUT] = stringify(withoutInlineMedia(input), String);
  }
  return attributes;
}

/** Records the response of a method as the SDK returns it, with camelCase fields except in decision answers. */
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

  if (Array.isArray(result.output)) {
    addResponsesOutput(span, result, result.output, attrs, recordOutputs);
    return;
  }

  // A decision answers each question of the request, keyed like the questions.
  if (isObjectLike(result.answers)) {
    // A score answer's `legend` returns a criterion that is an image as the image part.
    const outputMessages = recordOutputs
      ? getEvaluationOutputMessages(withoutInlineMedia(mapObjectValues(result.answers, toWireAnswer)))
      : undefined;
    if (outputMessages) {
      attrs[GEN_AI_OUTPUT_MESSAGES] = outputMessages;
    }
    span.setAttributes(attrs);
    return;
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

// The SDK takes and returns some decision fields in camelCase, but the conventions use the field names of the API.
function toWireQuestion(question: Record<string, unknown>): Record<string, unknown> {
  // The `criteria` keys of other questions, such as `choice`, are the caller's option names.
  const isExtract = typeof question.type === 'string' && /^(multi_)?extract_/.test(question.type);
  return isExtract && isObjectLike(question.criteria) && 'nullThreshold' in question.criteria
    ? { ...question, criteria: renameKeys(question.criteria, { nullThreshold: 'null_threshold' }) }
    : question;
}

const WIRE_ANSWER_KEYS: Record<string, string> = {
  pNull: 'p_null',
  spellConfidence: 'spell_confidence',
  pAbove: 'p_above',
  pBelow: 'p_below',
};

function toWireAnswer(answer: Record<string, unknown>): Record<string, unknown> {
  const wire = renameKeys(answer, WIRE_ANSWER_KEYS);
  if (Array.isArray(wire.steps)) {
    wire.steps = wire.steps.map(step => (isObjectLike(step) ? renameKeys(step, WIRE_ANSWER_KEYS) : step));
  }
  if (Array.isArray(wire.evidence)) {
    wire.evidence = wire.evidence.map(item =>
      isObjectLike(item) ? renameKeys(item, { nativeSources: 'native_sources' }) : item,
    );
  }
  return wire;
}

function renameKeys(record: Record<string, unknown>, names: Record<string, string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [names[key] ?? key, value]));
}

/** A Responses API response lists its text and tool calls as output items, and reports how it ended as `status`. */
function addResponsesOutput(
  span: Span,
  result: Record<string, unknown>,
  output: unknown[],
  attrs: Record<string, SpanAttributeValue>,
  recordOutputs: boolean,
): void {
  // A truncated response is `incomplete`, with the reason it stopped in `incompleteDetails`.
  const incompleteReason = isObjectLike(result.incompleteDetails) ? result.incompleteDetails.reason : undefined;
  const finishReason = typeof incompleteReason === 'string' ? incompleteReason : result.status;
  if (typeof finishReason === 'string') {
    attrs[GEN_AI_RESPONSE_FINISH_REASONS] = JSON.stringify([finishReason]);
  }
  span.setAttributes(attrs);

  if (result.status === 'failed') {
    span.setStatus(getErrorStatus(undefined));
  }

  if (recordOutputs) {
    // A stream that stopped early can leave an empty text part.
    const parts = toResponsesOutputParts(output).filter(part => part.type !== 'text' || part.content);
    if (parts.length > 0) {
      span.setAttribute(GEN_AI_OUTPUT_MESSAGES, stringify([{ role: 'assistant', parts }]));
    }
  }
}

function toOutputMessage(choice: Record<string, unknown>): GenAiOutputMessage {
  const message = isObjectLike(choice.message) ? choice.message : undefined;
  return {
    responseText: contentToString(message?.content),
    // The conventions record media output by modality only, and leave out audio transcripts for now.
    parts: isObjectLike(message?.audio) ? [{ type: 'blob', modality: 'audio' }] : undefined,
    toolCalls: Array.isArray(message?.toolCalls) ? message.toolCalls : undefined,
  };
}

/** Chat completions report `promptTokens`/`completionTokens`, the Responses API `inputTokens`/`outputTokens`. */
function getUsageAttributes(usage: Record<string, unknown>): Record<string, SpanAttributeValue> {
  const inputDetails = usage.promptTokensDetails ?? usage.inputTokensDetails;
  const outputDetails = usage.completionTokensDetails ?? usage.outputTokensDetails;
  const promptDetails = isObjectLike(inputDetails) ? inputDetails : {};
  const completionDetails = isObjectLike(outputDetails) ? outputDetails : {};

  const attrs: Record<string, SpanAttributeValue> = getTokenUsageAttributes(
    asNumber(usage.promptTokens ?? usage.inputTokens),
    asNumber(usage.completionTokens ?? usage.outputTokens),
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
