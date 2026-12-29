import { captureException, SPAN_STATUS_ERROR, stringify } from '@sentry/core';
import type { Span } from '@sentry/core';
import type { GenAiSpanResult } from '../core/span-hooks';
import { endStreamSpan, getErrorStatus } from '../core/utils';
import { recordTimeToFirstChunk } from '../core/time-to-first-chunk';
import { traceStream } from '../core/trace-stream';
import type { ContentPart, GoogleGenAIResponse } from './types';
import type { MessagePart } from './utils';
import { candidatesToMessageParts, setOutputMessagesAttribute } from './utils';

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
  /** A call whose arguments arrive in later chunks (`streamFunctionCallArguments`), keyed by JSON path. */
  streamedCall?: { args: Record<string, unknown> };
  streamedCallPart?: MessagePart;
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

/** Top-level arguments drop the `$.` of their JSON path. Nested ones keep the full path. */
function addPartialArgs(
  args: Record<string, unknown>,
  partialArgs: NonNullable<NonNullable<ContentPart['functionCall']>['partialArgs']>,
): void {
  for (const { jsonPath, stringValue, numberValue, boolValue, nullValue } of partialArgs) {
    const value = nullValue ? null : (stringValue ?? numberValue ?? boolValue);
    const key = jsonPath && /^\$\.[A-Za-z_$][\w$]*$/.test(jsonPath) ? jsonPath.slice(2) : jsonPath;
    const previous = key && args[key];
    if (key && value !== undefined) {
      args[key] = typeof value === 'string' && typeof previous === 'string' ? previous + value : value;
    }
  }
}

/**
 * Processes candidate content from a response chunk
 * @param chunk - The response chunk to process
 * @param state - The state of the streaming process
 * @param recordOutputs - Whether to record outputs
 */
function handleCandidateContent(chunk: GoogleGenAIResponse, state: StreamingState, recordOutputs: boolean): void {
  const newPartsStart = state.outputParts.length;
  if (recordOutputs) {
    state.outputParts.push(...candidatesToMessageParts(chunk.candidates));
  }

  // The SDK getter already extracts function calls from candidate parts. With `streamFunctionCallArguments`
  // (Vertex only), one call arrives in several chunks: the first has the name, the rest have `partialArgs`.
  for (const call of (chunk.functionCalls ?? []) as Array<ContentPart['functionCall']>) {
    if (call?.name && call.willContinue) {
      state.streamedCall = { ...call, args: {} };
      state.toolCalls.push(state.streamedCall);
      state.streamedCallPart = state.outputParts.slice(newPartsStart).find(part => part.type === 'tool_call');
    } else if (call?.name) {
      state.toolCalls.push(call);
    } else if (state.streamedCall && call?.partialArgs) {
      addPartialArgs(state.streamedCall.args, call.partialArgs);
      if (state.streamedCallPart) state.streamedCallPart.arguments = stringify(state.streamedCall.args, String);
    }
  }

  for (const candidate of chunk.candidates ?? []) {
    if (candidate?.finishReason && !state.finishReasons.includes(candidate.finishReason)) {
      state.finishReasons.push(candidate.finishReason);
    }

    for (const part of candidate?.content?.parts ?? []) {
      if (recordOutputs && part.text) state.responseTexts.push(part.text);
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
export function instrumentStream(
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
  return traceStream(
    stream,
    chunk => processChunk(chunk, state, recordOutputs, span),
    result => {
      if ('error' in result) {
        span.setStatus(getErrorStatus(abortSignal));
      }
      if (recordOutputs) {
        setOutputMessagesAttribute(span, state.outputParts);
      }
      if (typeof state.promptTokens === 'number') state.promptTokens += state.toolUsePromptTokens ?? 0;
      endStreamSpan(span, state, recordOutputs, () => beforeSpanEnd?.(result));
    },
  );
}
