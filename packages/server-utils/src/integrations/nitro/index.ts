import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import { captureStorageEvents } from './captureStorageEvents';
import { captureTracingEvents } from './captureTracingEvents';
import type { NitroShouldHandleError, NitroShouldHandleTaskError } from './nitroTypes';
import { captureServerTimingHeaders } from './setServerTimingHeaders';
import { INTEGRATION_NAME, SCHEDULED_TASKS_INTEGRATION_NAME } from './utils';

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
   * Create cache spans for `unstorage` operations, and for cached functions and handlers.
   *
   * @default true
   */
  storage?: boolean;

  /**
   * Callback deciding whether an error that reaches Nitro's `error` hook should be captured and sent to Sentry.
   * Not read by `@sentry/nuxt` yet.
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
    isStorageEnabled() {
      return storage;
    },
    getShouldHandleTaskError() {
      return shouldHandleTaskError;
    },
  };
}) satisfies IntegrationFn;

/**
 * Adds tracing for Nitro apps (`h3` >=2.0.0-0), covering requests, middleware and cache operations, and continues
 * server traces in the browser. Errors are captured by the Nitro plugin of `@sentry/nitro` or `@sentry/nuxt`.
 */
export const nitroIntegration = /* @__PURE__ */ defineIntegration(_nitroIntegration);

const _nitroScheduledTasksIntegration = (() => ({
  name: SCHEDULED_TASKS_INTEGRATION_NAME,
})) satisfies IntegrationFn;

/**
 * Sends Sentry Crons check-ins for scheduled Nitro tasks (Nitro 2 and 3), using the task name as the monitor slug.
 * Add this integration to the server SDK's integrations to opt in to scheduled-task monitoring.
 *
 * @experimental
 */
export const nitroScheduledTasksIntegration = /* @__PURE__ */ defineIntegration(_nitroScheduledTasksIntegration);
