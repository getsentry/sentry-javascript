import type { Span } from '@sentry/core';
import { isObjectLike } from '@sentry/core';
import { GEN_AI_RESPONSE_STREAMING } from '@sentry/conventions/attributes';
import type { GenAiSpanResult } from '../core/span-hooks';
import { recordTimeToFirstChunk } from '../core/time-to-first-chunk';
import { traceEventStream } from '../core/trace-event-stream';
import { getErrorStatus } from '../core/utils';
import { addResponseAttributes } from './utils';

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
  let response: unknown;
  let error: Record<string, unknown> | undefined;

  return traceEventStream(
    stream,
    event => {
      if (!isObjectLike(event)) {
        return;
      }
      if (isOutputEvent(event)) {
        recordTimeToFirstChunk(span);
      }
      if (isObjectLike(event.response)) {
        response = event.response;
        if (event.type === 'response.failed') {
          error = isObjectLike(event.response.error) ? event.response.error : event;
        }
      }
      if (event.type === 'error') {
        error = event;
      }
    },
    result => {
      span.setAttribute(GEN_AI_RESPONSE_STREAMING, true);
      addResponseAttributes(span, response, recordOutputs);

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
