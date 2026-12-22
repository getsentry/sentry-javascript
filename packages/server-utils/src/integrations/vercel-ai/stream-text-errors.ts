import {
  captureException,
  checkOrSetAlreadyCaught,
  getActiveSpan,
  isObjectLike,
  isThenable,
  spanToTraceContext,
  withScope,
} from '@sentry/core';
import type { Span } from '@sentry/core';
import { isCallerAbort } from '../../ai/core/utils';
import type { OrchestrionChannelContext } from '../../orchestrion/types';
import { safeChannelCallback, type TracingChannelPayloadWithSpan } from '../../tracing-channel';
import type { VercelAiTracingChannelFactory } from './vercel-ai-dc-subscriber';

type StreamTextContext = TracingChannelPayloadWithSpan<OrchestrionChannelContext>;

/**
 * Capture the errors of `streamText` calls that have no `onError`. `streamText` never throws them: it puts them in the
 * stream and by default only logs them. An app that sets `onError` handles them itself, so its calls are left alone.
 */
export function subscribeStreamTextErrors(tracingChannel: VercelAiTracingChannelFactory, channelName: string): void {
  const channel = tracingChannel<StreamTextContext>(channelName);
  const captures = new WeakMap<object, { captured: boolean }>();

  channel.start.subscribe(message => {
    const data = message as StreamTextContext;
    safeChannelCallback(() => {
      const options = data.arguments[0];
      if (!isObjectLike(options) || options.onError || isTelemetryDisabled(options, data)) {
        return;
      }
      // With `streamRetries` (v7), `onError` also runs for attempts that `ai` retries, and its presence changes how
      // `ai` buffers the stream.
      if (options.streamRetries !== undefined) {
        return;
      }

      const capture = { captured: false };
      captures.set(data, capture);
      const span = data._sentrySpan ?? getActiveSpan();
      // v4, whose models are `'v1'`, has no default `onError`. Later versions log the error, which ours replaces.
      const isV4 = isObjectLike(options.model) && options.model.specificationVersion === 'v1';
      const onError = ({ error }: { error: unknown }): void => {
        if (!isCallerAbort(options.abortSignal as AbortSignal | undefined)) {
          capture.captured = true;
          // An app can also report the error from the stream, which it reads after `onError` ran. Its event is the
          // better one, and once it is captured, the client drops ours.
          // oxlint-disable-next-line sdk/require-timer-unref -- the process must not exit before the capture
          setTimeout(() => captureStreamTextError(error, span), 0);
        }
        if (!isV4) {
          // oxlint-disable-next-line no-console, sdk/no-unsandboxed-console -- this is the log of the app, not of the SDK
          console.error(error);
        }
      };
      // A copy, because the app can use the same options object for another call.
      data.arguments[0] = { ...options, onError };
    });
  });

  channel.end.subscribe(message => {
    const data = message as StreamTextContext;
    const capture = captures.get(data);
    if (capture) {
      safeChannelCallback(() => ignoreFollowUpError(data.result, capture));
    }
  });
}

/**
 * A call that opted out with `isEnabled: false`. On v4 to v6 we set that flag ourselves to turn off the spans of `ai`,
 * but only for calls that got a span from us.
 */
function isTelemetryDisabled(options: Record<string, unknown>, data: StreamTextContext): boolean {
  const telemetry = options.telemetry ?? options.experimental_telemetry;
  return !data._sentrySpan && isObjectLike(telemetry) && telemetry.isEnabled === false;
}

function captureStreamTextError(error: unknown, span: Span | undefined): void {
  withScope(scope => {
    if (span) {
      scope.setContext('trace', spanToTraceContext(span));
    }
    captureException(error, { mechanism: { type: 'auto.ai.vercelai', handled: false } });
  });
}

/**
 * After a failure, `result.text` and the other result promises reject with a `NoOutputGeneratedError`. Mark it as
 * captured, so that one failure does not become two events when the app does not catch it.
 *
 * `ai` rejects `_finishReason` first, so this runs before the handlers of the app. The public getter would start to
 * read the stream.
 */
function ignoreFollowUpError(result: unknown, capture: { captured: boolean }): void {
  const finishReason =
    isObjectLike(result) && isObjectLike(result._finishReason) ? result._finishReason.promise : undefined;
  if (isThenable(finishReason)) {
    finishReason.then(undefined, (error: unknown) => {
      if (capture.captured) {
        checkOrSetAlreadyCaught(error);
      }
    });
  }
}
