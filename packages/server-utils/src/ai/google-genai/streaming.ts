import { captureException, isObjectLike, SPAN_STATUS_ERROR } from '@sentry/core';
import type { Span } from '@sentry/core';
import type { GenAiSpanResult } from '../core/span-hooks';
import { endStreamSpan, getErrorStatus } from '../core/utils';
import { recordTimeToFirstChunk } from '../core/time-to-first-chunk';
import type { ContentPart, GoogleGenAIResponse, PartialArg } from './types';
import type { MessagePart } from './utils';
import { partToMessagePart, setOutputMessagesAttribute } from './utils';

type FunctionCall = NonNullable<ContentPart['functionCall']>;

/**
 * State object used to accumulate information from a stream of Google GenAI events.
 */
interface StreamingState {
  /** Collected response text fragments (for output recording). */
  responseTexts: string[];
  /** Reasons for finishing the response, as reported by the API. */
  finishReasons: string[];
  /** The response ID. */
  responseId?: string;
  /** The model name. */
  responseModel?: string;
  /** Number of prompt/input tokens used. Tool-use prompt tokens are added when the stream ends. */
  promptTokens?: number;
  toolUsePromptTokens?: number;
  /** Number of completion/output tokens used. */
  completionTokens?: number;
  candidateTokens?: number;
  reasoningOutputTokens?: number;
  /** Number of total tokens used. */
  totalTokens?: number;
  cacheReadInputTokens?: number;
  /** Accumulated tool calls (finalized) */
  toolCalls: Array<Record<string, unknown>>;
  /** Accumulated output message parts (for output recording). */
  outputParts: MessagePart[];
  /** A function call whose fragments are still arriving (`streamFunctionCallArguments`). */
  partialFunctionCall?: FunctionCall;
}

/**
 * Checks if a response chunk contains an error
 * @param chunk - The response chunk to check
 * @param span - The span to update if error is found
 * @returns Whether an error occurred
 */
function isErrorChunk(chunk: GoogleGenAIResponse, span: Span): boolean {
  const feedback = chunk?.promptFeedback;
  if (feedback?.blockReason) {
    const message = feedback.blockReasonMessage ?? feedback.blockReason;
    span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
    captureException(`Content blocked: ${message}`, {
      mechanism: { handled: false, type: 'auto.ai.google_genai' },
    });
    return true;
  }
  return false;
}

/**
 * Processes response metadata from a chunk
 * @param chunk - The response chunk to process
 * @param state - The state of the streaming process
 */
function handleResponseMetadata(chunk: GoogleGenAIResponse, state: StreamingState): void {
  if (typeof chunk.responseId === 'string') state.responseId = chunk.responseId;
  if (typeof chunk.modelVersion === 'string') state.responseModel = chunk.modelVersion;

  const usage = chunk.usageMetadata;
  if (usage) {
    if (typeof usage.promptTokenCount === 'number') state.promptTokens = usage.promptTokenCount;
    if (typeof usage.toolUsePromptTokenCount === 'number') state.toolUsePromptTokens = usage.toolUsePromptTokenCount;
    if (typeof usage.candidatesTokenCount === 'number') state.candidateTokens = usage.candidatesTokenCount;
    if (typeof usage.thoughtsTokenCount === 'number') state.reasoningOutputTokens = usage.thoughtsTokenCount;
    if (state.candidateTokens !== undefined || state.reasoningOutputTokens !== undefined) {
      state.completionTokens = (state.candidateTokens ?? 0) + (state.reasoningOutputTokens ?? 0);
    }
    if (typeof usage.totalTokenCount === 'number') state.totalTokens = usage.totalTokenCount;
    if (typeof usage.cachedContentTokenCount === 'number') state.cacheReadInputTokens = usage.cachedContentTokenCount;
  }
}

const JSON_PATH_SEGMENT = /\.([^.[\]]+)|\[(\d+)\]|\['([^']*)'\]|\["([^"]*)"\]/y;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseJsonPath(jsonPath: string): Array<string | number> | undefined {
  if (!jsonPath.startsWith('$')) return undefined;

  const path: Array<string | number> = [];
  JSON_PATH_SEGMENT.lastIndex = 1;
  while (JSON_PATH_SEGMENT.lastIndex < jsonPath.length) {
    const match = JSON_PATH_SEGMENT.exec(jsonPath);
    if (!match) return undefined;
    const key = match[2] !== undefined ? Number(match[2]) : (match[1] ?? match[3] ?? match[4] ?? '');
    if (typeof key === 'string' && UNSAFE_KEYS.has(key)) return undefined;
    path.push(key);
  }
  return path.length ? path : undefined;
}

function partialArgValue(arg: PartialArg): unknown {
  if (arg.stringValue !== undefined) return arg.stringValue;
  if (arg.numberValue !== undefined) return arg.numberValue;
  if (arg.boolValue !== undefined) return arg.boolValue;
  if (arg.nullValue !== undefined) return null;
  // A fragment without a value only ends a streamed string.
  return undefined;
}

// Only append to arrays, so a bogus index cannot turn into a huge sparse array when serialized.
function canSet(target: unknown, key: string | number): boolean {
  return !Array.isArray(target) || (typeof key === 'number' && key <= target.length);
}

/** Writes a streamed argument fragment into `args`. A string streamed in several fragments is concatenated. */
function applyPartialArg(args: Record<PropertyKey, unknown>, arg: PartialArg): void {
  const path = arg.jsonPath ? parseJsonPath(arg.jsonPath) : undefined;
  const key = path?.pop();
  const value = partialArgValue(arg);
  if (!path || key === undefined || value === undefined) return;

  let target = args;
  for (const [i, segment] of path.entries()) {
    if (!canSet(target, segment)) return;
    if (!isObjectLike(target[segment])) {
      target[segment] = typeof (path[i + 1] ?? key) === 'number' ? [] : {};
    }
    target = target[segment] as Record<PropertyKey, unknown>;
  }

  if (!canSet(target, key)) return;
  const previous = target[key];
  target[key] = typeof value === 'string' && typeof previous === 'string' ? previous + value : value;
}

function finishPartialFunctionCall(state: StreamingState, recordOutputs: boolean): void {
  const call = state.partialFunctionCall;
  if (!call) return;

  state.partialFunctionCall = undefined;
  state.toolCalls.push(call);
  if (recordOutputs) {
    const part = partToMessagePart({ functionCall: call });
    if (part) state.outputParts.push(part);
  }
}

/**
 * With `streamFunctionCallArguments` (Vertex only), a single function call arrives over several chunks: the
 * name first, then its arguments as `partialArgs`, with `willContinue` set on every fragment but the last.
 */
function addFunctionCallFragment(state: StreamingState, fragment: FunctionCall, recordOutputs: boolean): void {
  if (fragment.name && state.partialFunctionCall?.name) {
    // The previous call never sent its last fragment.
    finishPartialFunctionCall(state, recordOutputs);
  }

  const call = (state.partialFunctionCall ??= {});
  if (fragment.id) call.id ??= fragment.id;
  if (fragment.name) call.name ??= fragment.name;
  if (fragment.args) call.args = { ...call.args, ...fragment.args };
  for (const arg of fragment.partialArgs ?? []) {
    applyPartialArg((call.args ??= {}), arg);
  }

  if (!fragment.willContinue) {
    finishPartialFunctionCall(state, recordOutputs);
  }
}

/**
 * Processes candidate content from a response chunk
 * @param chunk - The response chunk to process
 * @param state - The state of the streaming process
 * @param recordOutputs - Whether to record outputs
 */
function handleCandidateContent(chunk: GoogleGenAIResponse, state: StreamingState, recordOutputs: boolean): void {
  const fragments = new Set<FunctionCall>();

  // The SDK getter already extracts function calls from candidate parts.
  if (Array.isArray(chunk.functionCalls)) {
    for (const call of chunk.functionCalls as FunctionCall[]) {
      if (state.partialFunctionCall || call.willContinue || call.partialArgs) {
        fragments.add(call);
        addFunctionCallFragment(state, call, recordOutputs);
      } else {
        state.toolCalls.push(call);
      }
    }
  }

  for (const candidate of chunk.candidates ?? []) {
    if (candidate?.finishReason && !state.finishReasons.includes(candidate.finishReason)) {
      state.finishReasons.push(candidate.finishReason);
    }

    if (!recordOutputs) continue;

    for (const part of candidate?.content?.parts ?? []) {
      if (part.text) state.responseTexts.push(part.text);
      // Streamed fragments were recorded above, as the call they assemble into.
      if (part.functionCall && fragments.has(part.functionCall)) continue;
      const messagePart = partToMessagePart(part);
      if (messagePart) state.outputParts.push(messagePart);
    }
  }
}

/**
 * Whether a chunk carries new model output, which is what `gen_ai.response.time_to_first_chunk` measures.
 * Chunks with only usage, a finish reason or a thought signature do not.
 */
function hasOutput(chunk: GoogleGenAIResponse): boolean {
  return (chunk.candidates ?? []).some(candidate =>
    (candidate?.content?.parts ?? []).some(part => !!(part.text || part.functionCall || part.inlineData)),
  );
}

/**
 * Processes a single chunk from the Google GenAI stream
 * @param chunk - The chunk to process
 * @param state - The state of the streaming process
 * @param recordOutputs - Whether to record outputs
 * @param span - The span to update
 */
function processChunk(chunk: GoogleGenAIResponse, state: StreamingState, recordOutputs: boolean, span: Span): void {
  if (!chunk || isErrorChunk(chunk, span)) return;
  if (hasOutput(chunk)) {
    recordTimeToFirstChunk(span);
  }
  handleResponseMetadata(chunk, state);
  handleCandidateContent(chunk, state, recordOutputs);
}

/**
 * Instruments an async iterable stream of Google GenAI response chunks, updates the span with
 * streaming attributes and (optionally) the aggregated output text, and yields
 * each chunk from the input stream unchanged.
 */
export async function* instrumentStream(
  stream: AsyncIterable<GoogleGenAIResponse>,
  span: Span,
  recordOutputs: boolean,
  abortSignal?: AbortSignal,
  beforeSpanEnd?: (result: GenAiSpanResult<never>) => void,
): AsyncGenerator<GoogleGenAIResponse, void, unknown> {
  const state: StreamingState = {
    responseTexts: [],
    finishReasons: [],
    toolCalls: [],
    outputParts: [],
  };
  const result: GenAiSpanResult<never> = {};

  try {
    for await (const chunk of stream) {
      processChunk(chunk, state, recordOutputs, span);
      yield chunk;
    }
  } catch (error) {
    span.setStatus(getErrorStatus(abortSignal));
    result.error = error;
    throw error;
  } finally {
    finishPartialFunctionCall(state, recordOutputs);
    if (recordOutputs) {
      setOutputMessagesAttribute(span, state.outputParts);
    }
    if (typeof state.promptTokens === 'number') state.promptTokens += state.toolUsePromptTokens ?? 0;
    endStreamSpan(span, state, recordOutputs, () => beforeSpanEnd?.(result));
  }
}
