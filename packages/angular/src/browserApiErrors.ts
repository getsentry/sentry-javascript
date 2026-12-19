import { browserApiErrorsIntegration as originalBrowserApiErrorsIntegration } from '@sentry/browser';

/**
 * Captures errors thrown in callbacks of `setTimeout`, `setInterval`, `requestAnimationFrame`,
 * event listeners and `XMLHttpRequest`, and sends them to Sentry with the name of the callback and
 * the event target.
 *
 * Requires SDK options: None. If you set
 * {@link https://docs.sentry.io/platforms/javascript/configuration/options/#sample-rate sampleRate}
 * to `0`, this integration will not send any errors to Sentry.
 *
 * Enabled by default: No. It catches errors before Angular's `ErrorHandler` does, so these events
 * skip the error extraction of `createErrorHandler`, for example for `HttpErrorResponse` or your
 * own `extractor`.
 *
 * Enable when: You want errors from scripts on another origin that are loaded without CORS, such as
 * third-party scripts. Without this integration, the browser only reports them as `Script error.`,
 * which the SDK drops by default.
 *
 * @example
 * ```js
 * Sentry.init({
 *   integrations: [Sentry.browserApiErrorsIntegration()],
 * });
 * ```
 *
 * @see https://docs.sentry.io/platforms/javascript/configuration/integrations/browserapierrors/
 */
export const browserApiErrorsIntegration: typeof originalBrowserApiErrorsIntegration =
  originalBrowserApiErrorsIntegration;
