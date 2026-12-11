import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import { captureStorageEvents } from './captureStorageEvents';
import { captureTracingEvents } from './captureTracingEvents';
import type { NitroShouldHandleError, NitroShouldHandleTaskError } from './nitroTypes';
import { captureServerTimingHeaders } from './setServerTimingHeaders';
import { INTEGRATION_NAME } from './utils';

export interface NitroIntegrationOptions {
  /**
   * Create `middleware` spans for h3 middleware.
   *
   * @default true
   */
  middleware?: boolean;

  /**
   * Set `Server-Timing` response headers carrying the current `sentry-trace`/`baggage`, so the browser
   * SDK can connect a pageload trace to the backend trace.
   *
   * @default true
   */
  serverTiming?: boolean;

  /**
   * Create cache spans for unstorage operations.
   *
   * @default true
   */
  storage?: boolean;

  /**
   * Callback deciding whether an error that reaches Nitro's `error` hook should be captured and sent to Sentry.
   * The second argument is Nitro's error context, with the request `event` when the error came from a request.
   * An error thrown in a route arrives wrapped in h3's `HTTPError`, with the thrown error in `cause`.
   *
   * By default, all errors are sent except h3 `HTTPError`s with a 3xx or 4xx status that the app throws.
   * h3's wrapper copies the status of the thrown error and has `unhandled: true`, so the wrapper is sent.
   * Errors thrown by Nitro tasks go to `shouldHandleTaskError` instead, unless they propagate out of a request handler.
   *
   * Set to `false` to turn off Sentry's capture of these errors; you can then capture them yourself with
   * `Sentry.captureException`.
   *
   * @example
   *
   * ```javascript
   * import { HTTPError } from 'nitro/h3';
   *
   * Sentry.init({
   *   integrations: [
   *     Sentry.nitroIntegration({
   *       shouldHandleError(error) {
   *         return !HTTPError.isError(error) || error.status >= 500;
   *       },
   *     }),
   *   ],
   * });
   * ```
   */
  shouldHandleError?: NitroShouldHandleError;

  /**
   * Callback deciding whether an error thrown by a Nitro task should be captured and sent to Sentry.
   * The second argument is Nitro's task event, with the task's `name`, `payload` and `context`.
   *
   * By default, all task errors are sent.
   *
   * Set to `false` to turn off Sentry's capture of task errors; you can then capture them yourself with
   * `Sentry.captureException`.
   *
   * A task error that propagates out of a request handler, for example from a `runTask()` call whose rejection is not
   * caught, also reaches Nitro's `error` hook, where `shouldHandleError` decides whether to send it.
   *
   * @example
   *
   * ```javascript
   * Sentry.init({
   *   integrations: [
   *     Sentry.nitroIntegration({
   *       shouldHandleTaskError(error, task) {
   *         return task.name !== 'cache:warm';
   *       },
   *     }),
   *   ],
   * });
   * ```
   */
  shouldHandleTaskError?: NitroShouldHandleTaskError;
}

const _nitroIntegration = ((options: NitroIntegrationOptions = {}) => {
  const { middleware = true, serverTiming = true, storage = true, shouldHandleError, shouldHandleTaskError } = options;

  return {
    name: INTEGRATION_NAME,
    setupOnce() {
      captureTracingEvents({ middleware });

      if (storage) {
        captureStorageEvents();
      }

      if (serverTiming) {
        captureServerTimingHeaders();
      }
    },
    getShouldHandleError() {
      return shouldHandleError;
    },
    getShouldHandleTaskError() {
      return shouldHandleTaskError;
    },
  };
}) satisfies IntegrationFn;

/**
 * Instruments a Nitro server via its `node:diagnostics_channel` tracing channels: HTTP server and
 * middleware spans (h3/srvx), cache spans (unstorage) and `Server-Timing` trace-propagation headers.
 * It subscribes to those channels, so it is inert unless a Nitro app (or a framework that enables the
 * same tracing channels) is running.
 *
 * Registered regardless of whether tracing is enabled, because trace propagation must work in
 * tracing-without-performance mode too; without tracing, the spans it starts are non-recording.
 * Errors are captured by the Nitro `error` hook of the `sentryNitro()` module or the `@sentry/nitro` runtime plugin,
 * which read `shouldHandleError` and `shouldHandleTaskError` from this integration. `@sentry/nuxt` has its own Nitro
 * `error` hook and does not read `shouldHandleError` yet.
 */
export const nitroIntegration = /* @__PURE__ */ defineIntegration(_nitroIntegration);
