import type { Span } from '@sentry/core';
import { isObjectLike } from '@sentry/core';
import { GEN_AI_RESPONSE_STREAMING } from '@sentry/conventions/attributes';
import type { GenAiSpanResult } from '../core/span-hooks';
import { recordTimeToFirstChunk } from '../core/time-to-first-chunk';
import { traceEventStream } from '../core/trace-event-stream';
import { getErrorStatus } from '../core/utils';
import { addResponseAttributes } from './utils';

const FINAL_EVENTS = ['response.completed', 'response.incomplete', 'response.failed'];

interface StreamState {
  /** The response of the last event, which carries the whole response. */
  final?: Record<string, unknown>;
  /** The response of an earlier event, such as `response.created`, which still has no output. */
  partial?: Record<string, unknown>;
  text: string;
  /** Output items by id, with the arguments streamed so far. */
  items: Map<unknown, Record<string, unknown>>;
  error?: Record<string, unknown>;
}

/** Text, reasoning and tool-call arguments stream as `*.delta` events; a tool call's name comes with its output item. */
function isOutputEvent(event: Record<string, unknown>): boolean {
  const { type, item } = event;
  if (typeof type !== 'string') {
    return false;
  }
  if (type.endsWith('.delta')) {
    return !!event.delta;
  }
  if (type === 'response.output_item.added') {
    return isObjectLike(item) && item.type === 'function_call' && !!item.name;
  }
  return type === 'response.image_generation_call.partial_image';
}

function processEvent(event: Record<string, unknown>, state: StreamState, recordOutputs: boolean): void {
  const { type, response, delta } = event;
  if (isObjectLike(response)) {
    if (FINAL_EVENTS.includes(type as string)) {
      state.final = response;
    } else {
      state.partial = response;
    }
    if (type === 'response.failed') {
      state.error = isObjectLike(response.error) ? response.error : event;
    }
  }
  if (type === 'error') {
    state.error = event;
  }
  if (!recordOutputs) {
    return;
  }
  if (type === 'response.output_text.delta' && typeof delta === 'string') {
    state.text += delta;
  }
  if (type === 'response.output_item.added' && isObjectLike(event.item)) {
    state.items.set(event.item.id, { ...event.item, arguments: '' });
  }
  const item = state.items.get(event.itemId);
  if (type === 'response.function_call_arguments.delta' && item && typeof delta === 'string') {
    item.arguments += delta;
  }
}

/** A stream that stopped before its last event: the output that arrived, in the shape of a response. */
function toPartialResponse(state: StreamState): Record<string, unknown> {
  return {
    id: state.partial?.id,
    model: state.partial?.model,
    output: [
      { type: 'message', content: [{ type: 'output_text', text: state.text }] },
      ...[...state.items.values()].filter(item => item.type === 'function_call'),
    ],
  };
}

/**
 * Instruments a streamed Responses API response in place and ends `span` when the stream finishes. The last event
 * (`response.completed`, `response.incomplete` or `response.failed`) carries the whole response, so it is recorded
 * like a response that was not streamed. An `error` or `response.failed` event fails the span.
 *
 * Returns `false` for a value that is not a stream, leaving it untouched.
 */
export function instrumentResponsesStream(
  stream: unknown,
  span: Span,
  recordOutputs: boolean,
  abortSignal: AbortSignal | undefined,
  onEnd: (result: GenAiSpanResult<unknown>) => void,
): boolean {
  const state: StreamState = { text: '', items: new Map() };

  return traceEventStream(
    stream,
    event => {
      if (!isObjectLike(event)) {
        return;
      }
      if (isOutputEvent(event)) {
        recordTimeToFirstChunk(span);
      }
      processEvent(event, state, recordOutputs);
    },
    result => {
      span.setAttribute(GEN_AI_RESPONSE_STREAMING, true);
      addResponseAttributes(span, state.final ?? toPartialResponse(state), recordOutputs);

      const { error } = state;
      if ('error' in result) {
        span.setStatus(getErrorStatus(abortSignal));
      } else if (error) {
        span.setStatus(getErrorStatus(undefined));
      }

      onEnd('error' in result ? result : error ? { error } : {});
      span.end();
    },
  );
}
