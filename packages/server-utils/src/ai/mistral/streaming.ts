import type { Span } from '@sentry/core';
import type { GenAiSpanResult } from '../core/span-hooks';
import { contentToString } from '../core/message-content';
import { endStreamSpan, getErrorStatus, setOutputMessagesAttribute } from '../core/utils';
import { recordTimeToFirstChunk } from '../core/time-to-first-chunk';
import { traceEventStream } from '../core/trace-event-stream';
import type { MistralCompletionChunk, MistralToolCall } from './types';

/**
 * State accumulated while consuming a Mistral event stream.
 */
interface StreamingState {
  responseTexts: string[];
  finishReasons: string[];
  responseId: string;
  responseModel: string;
  promptTokens: number | undefined;
  completionTokens: number | undefined;
  totalTokens: number | undefined;
  /** Tool calls accumulated by their delta `index`; `function.arguments` arrives fragmented. */
  toolCalls: Record<number, MistralToolCall>;
}

function createStreamingState(): StreamingState {
  return {
    responseTexts: [],
    finishReasons: [],
    responseId: '',
    responseModel: '',
    promptTokens: undefined,
    completionTokens: undefined,
    totalTokens: undefined,
    toolCalls: {},
  };
}

function processToolCalls(toolCalls: MistralToolCall[], state: StreamingState): void {
  for (const toolCall of toolCalls) {
    const index = toolCall.index;
    if (index === undefined || !toolCall.function) {
      continue;
    }

    const existing = state.toolCalls[index];
    if (!existing) {
      state.toolCalls[index] = {
        ...toolCall,
        function: { name: toolCall.function.name, arguments: toolCall.function.arguments ?? '' },
      };
    } else if (toolCall.function.arguments && existing.function) {
      existing.function.arguments = `${existing.function.arguments}${toolCall.function.arguments}`;
    }
  }
}

function processChunk(chunk: MistralCompletionChunk, state: StreamingState, recordOutputs: boolean): void {
  state.responseId = chunk.id ?? state.responseId;
  state.responseModel = chunk.model ?? state.responseModel;

  if (chunk.usage) {
    // Input tokens stay constant across the stream; output tokens are only finalized in the last
    // event, so we overwrite on every event that carries usage to guarantee the totals are set.
    state.promptTokens = chunk.usage.promptTokens;
    state.completionTokens = chunk.usage.completionTokens;
    state.totalTokens = chunk.usage.totalTokens;
  }

  for (const choice of chunk.choices ?? []) {
    if (recordOutputs) {
      // Deltas carry either a plain string or the same content-chunk array the non-streaming
      // responses use, so both go through `contentToString`.
      const content = contentToString(choice.delta?.content);
      if (content) {
        state.responseTexts.push(content);
      }
      if (choice.delta?.toolCalls) {
        processToolCalls(choice.delta.toolCalls, state);
      }
    }
    if (choice.finishReason) {
      state.finishReasons.push(choice.finishReason);
    }
  }
}

/**
 * Whether a chunk carries new model output, which is what `gen_ai.response.time_to_first_chunk` measures.
 * Role-only, usage-only and finish chunks do not.
 */
function hasOutput(chunk: MistralCompletionChunk): boolean {
  return (chunk.choices ?? []).some(({ delta }) => !!(contentToString(delta?.content) || delta?.toolCalls?.length));
}

/** Mistral yields `CompletionEvent` objects that wrap the chunk under `data`. */
function processEvent(event: unknown, state: StreamingState, recordOutputs: boolean, span: Span): void {
  const chunk = (event as { data?: MistralCompletionChunk } | undefined)?.data;
  if (chunk && typeof chunk === 'object') {
    if (hasOutput(chunk)) {
      recordTimeToFirstChunk(span);
    }
    processChunk(chunk, state, recordOutputs);
  }
}

/**
 * Instrument a Mistral event stream in place: accumulate response attributes as it is drained and
 * end `span` when it finishes.
 *
 * Returns `false` for a value that is not a stream, leaving it untouched.
 */
export function instrumentEventStream(
  stream: unknown,
  span: Span,
  recordOutputs: boolean,
  abortSignal?: AbortSignal,
  beforeSpanEnd?: (result: GenAiSpanResult<never>) => void,
): boolean {
  const state = createStreamingState();

  return traceEventStream(
    stream,
    event => processEvent(event, state, recordOutputs, span),
    result => {
      if ('error' in result) {
        span.setStatus(getErrorStatus(abortSignal));
      }

      const toolCalls = Object.values(state.toolCalls);

      if (recordOutputs) {
        // Set the authoritative `gen_ai.output.messages` alongside the deprecated response attributes
        // `endStreamSpan` writes, so tool calls survive Relay's lossy migration. A stream is a single
        // assistant turn, so the accumulated fragments make up one message.
        setOutputMessagesAttribute(span, {
          responseText: state.responseTexts.join(''),
          toolCalls,
          finishReason: state.finishReasons[0],
        });
      }

      endStreamSpan(span, { ...state, toolCalls }, recordOutputs, () => beforeSpanEnd?.(result));
    },
  );
}
