import type { Span } from '@sentry/core';
import { getSpanStatusFromHttpCode, isObjectLike, SPAN_STATUS_ERROR } from '@sentry/core';
import { GEN_AI_RESPONSE_STREAMING } from '@sentry/conventions/attributes';
import type { GenAiSpanResult } from '../core/span-hooks';
import { getToolCallKey } from '../core/streaming-tool-calls';
import { recordTimeToFirstChunk } from '../core/time-to-first-chunk';
import { traceEventStream } from '../core/trace-event-stream';
import { setErrorStatus } from '../core/utils';
import { addResponseAttributes } from './utils';

interface StreamToolCall {
  id?: string;
  type?: string;
  function: { name?: string; arguments: string };
}

interface StreamChoice {
  content: string;
  audio: boolean;
  toolCalls: Map<string, StreamToolCall>;
  keyByIndex: Map<number, string>;
  lastToolCallKey?: string;
  finishReason?: string;
}

interface StreamState {
  id?: unknown;
  model?: unknown;
  usage?: unknown;
  error?: { code?: unknown; message?: unknown };
  choices: Map<number, StreamChoice>;
}

function processToolCalls(toolCalls: unknown[], choice: StreamChoice): void {
  for (const toolCall of toolCalls) {
    if (!isObjectLike(toolCall) || !isObjectLike(toolCall.function)) {
      continue;
    }
    const fn = toolCall.function;
    const name = typeof fn.name === 'string' ? fn.name : undefined;
    const args = typeof fn.arguments === 'string' ? fn.arguments : '';
    const key = getToolCallKey(toolCall, name, {
      calls: choice.toolCalls,
      keyByIndex: choice.keyByIndex,
      lastKey: choice.lastToolCallKey,
    });
    choice.lastToolCallKey = key;

    const existing = choice.toolCalls.get(key);
    if (existing) {
      existing.function.arguments += args;
    } else {
      choice.toolCalls.set(key, {
        id: typeof toolCall.id === 'string' ? toolCall.id : undefined,
        type: typeof toolCall.type === 'string' ? toolCall.type : undefined,
        function: { name, arguments: args },
      });
    }
  }
}

function processChunk(chunk: Record<string, unknown>, state: StreamState, recordOutputs: boolean, span: Span): void {
  state.id ??= chunk.id;
  state.model ??= chunk.model;
  // Usage arrives on the last chunk; a later chunk always has the final numbers.
  if (isObjectLike(chunk.usage)) state.usage = chunk.usage;
  if (isObjectLike(chunk.error)) state.error = chunk.error;

  for (const delta of Array.isArray(chunk.choices) ? chunk.choices : []) {
    if (!isObjectLike(delta)) continue;
    const index = typeof delta.index === 'number' ? delta.index : 0;
    let choice = state.choices.get(index);
    if (!choice) {
      choice = { content: '', audio: false, toolCalls: new Map(), keyByIndex: new Map() };
      state.choices.set(index, choice);
    }

    const message = isObjectLike(delta.delta) ? delta.delta : {};
    const content = typeof message.content === 'string' ? message.content : '';
    const toolCalls = Array.isArray(message.toolCalls) ? message.toolCalls : [];
    // Reasoning and refusals are output too, and reasoning can stream for a long time before the answer.
    const reasoningDetails = Array.isArray(message.reasoningDetails) ? message.reasoningDetails : [];
    const audio = isObjectLike(message.audio) ? message.audio : undefined;
    if (
      content ||
      toolCalls.length ||
      message.reasoning ||
      message.refusal ||
      // A signature alone is not output.
      reasoningDetails.some(detail => isObjectLike(detail) && (detail.type !== 'reasoning.text' || detail.text)) ||
      audio?.data ||
      audio?.transcript
    ) {
      recordTimeToFirstChunk(span);
    }
    if (recordOutputs) {
      choice.content += content;
      choice.audio ||= !!audio;
      processToolCalls(toolCalls, choice);
    }
    if (typeof delta.finishReason === 'string') {
      choice.finishReason = delta.finishReason;
    }
  }
}

/** The accumulated stream in the shape of a chat completion, so it is recorded like one. */
function toChatResult(state: StreamState): Record<string, unknown> {
  return {
    id: state.id,
    model: state.model,
    usage: state.usage,
    choices: [...state.choices.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, choice]) => ({
        finishReason: choice.finishReason,
        message: {
          content: choice.content || undefined,
          audio: choice.audio ? {} : undefined,
          toolCalls: choice.toolCalls.size ? [...choice.toolCalls.values()] : undefined,
        },
      })),
  };
}

/**
 * Instruments a streamed chat completion in place: records the response as the stream is read and ends `span`
 * when it finishes. OpenRouter reports an error that happens mid-stream as a chunk with an `error`, not as a
 * failed read, so that chunk fails the span too.
 *
 * Returns `false` for a value that is not a stream, leaving it untouched.
 */
export function instrumentChatStream(
  stream: unknown,
  span: Span,
  recordOutputs: boolean,
  abortSignal: AbortSignal | undefined,
  onEnd: (result: GenAiSpanResult<unknown>) => void,
): boolean {
  const state: StreamState = { choices: new Map() };

  return traceEventStream(
    stream,
    chunk => isObjectLike(chunk) && processChunk(chunk, state, recordOutputs, span),
    result => {
      span.setAttribute(GEN_AI_RESPONSE_STREAMING, true);
      addResponseAttributes(span, toChatResult(state), recordOutputs);

      const { error } = state;
      if ('error' in result) {
        setErrorStatus(span, abortSignal);
      } else if (error) {
        const status = typeof error.code === 'number' ? getSpanStatusFromHttpCode(error.code) : undefined;
        span.setStatus(
          status?.code === SPAN_STATUS_ERROR ? status : { code: SPAN_STATUS_ERROR, message: 'internal_error' },
        );
      }

      onEnd('error' in result ? result : error ? { error } : {});
      span.end();
    },
  );
}
