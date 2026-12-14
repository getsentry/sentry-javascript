import { captureException } from '@sentry/browser';
import { isError } from '@sentry/core';
import type { ErrorInfo } from 'react';

/**
 * The error info React DOM passes to the `onCaughtError`, `onUncaughtError` and `onRecoverableError` options of
 * `createRoot` and `hydrateRoot`. It is not React's `ErrorInfo` (`componentStack?: string | null`), which is only
 * used by `componentDidCatch`.
 *
 * This is not derived from `@types/react-dom`, because it is not a dependency and its types differ between versions:
 * - v18 only has `onRecoverableError`, with `ErrorInfo` (`componentStack?: string`).
 * - v19 adds `onCaughtError` and `onUncaughtError`, with an inline `componentStack?: string | undefined`.
 *
 * With `exactOptionalPropertyTypes`, `string` and `string | undefined` are not interchangeable for an optional
 * property. Taking `string | undefined` accepts the error info of all three options in both versions.
 */
type ReactDOMErrorInfo = { componentStack?: string | undefined };

/**
 * Recurse through `error.cause` chain to set cause on an error.
 */
export function setCause(error: Error & { cause?: Error }, cause: Error): void {
  const seenErrors = new WeakSet();

  function recurse(error: Error & { cause?: Error }, cause: Error): void {
    // If we've already seen the error, there is a recursive loop somewhere in the error's
    // cause chain. Let's just bail out then to prevent a stack overflow.
    if (seenErrors.has(error)) {
      return;
    }
    if (error.cause) {
      // We can only link to an `Error` cause, not e.g. a string (`new Error('x', { cause: 'y' })`).
      if (!isError(error.cause)) {
        return;
      }
      seenErrors.add(error);
      return recurse(error.cause, cause);
    }
    error.cause = cause;
  }

  recurse(error, cause);
}

/**
 * Captures an error that was thrown by a React ErrorBoundary or React root.
 *
 * @param error The error to capture.
 * @param errorInfo The errorInfo provided by React.
 * @param hint Optional additional data to attach to the Sentry event.
 * @returns the id of the captured Sentry event.
 */
export function captureReactException(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  error: any,
  { componentStack }: ErrorInfo,
  hint?: Parameters<typeof captureException>[1],
): string {
  // Create a stack trace from the componentStack param and link it to the original error
  // using `error.cause`. Linking errors requires the `LinkedErrors` integration be enabled.
  // See: https://reactjs.org/blog/2020/08/10/react-v17-rc.html#native-component-stacks
  //
  // Although `componentDidCatch` is typed to accept an `Error` object, it can also be invoked
  // with non-error objects. This is why we need to check if the error is an error-like object.
  // See: https://github.com/getsentry/sentry-javascript/issues/6167
  if (isError(error) && componentStack) {
    const errorBoundaryError = new Error(error.message);
    errorBoundaryError.name = `React ErrorBoundary ${error.name}`;
    errorBoundaryError.stack = componentStack;

    // Using the `LinkedErrors` integration to link the errors together.
    setCause(error, errorBoundaryError);
  }

  // oxlint-disable-next-line sdk/require-exception-mechanism -- public API, passes the caller's hint through
  return captureException(error, hint);
}

/**
 * Creates an error handler that can be used with the `onCaughtError`, `onUncaughtError`,
 * and `onRecoverableError` options in `createRoot` and `hydrateRoot` React DOM methods.
 *
 * @param callback An optional callback that will be called after the error is captured.
 * Use this to add custom handling for errors.
 *
 * @example
 *
 * ```JavaScript
 * const root = createRoot(container, {
 *  onCaughtError: Sentry.reactErrorHandler(),
 *  onUncaughtError: Sentry.reactErrorHandler((error, errorInfo) => {
 *    console.warn('Caught error', error, errorInfo.componentStack);
 *  });
 * });
 * ```
 */
export function reactErrorHandler(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  callback?: (error: any, errorInfo: ReactDOMErrorInfo, eventId: string) => void,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): (error: any, errorInfo: ReactDOMErrorInfo) => void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (error: any, errorInfo: ReactDOMErrorInfo) => {
    const hasCallback = !!callback;
    // React's `ErrorInfo` expects a string, React DOM's `componentStack` can be `undefined`
    const eventId = captureReactException(
      error,
      { componentStack: errorInfo.componentStack ?? '' },
      { mechanism: { handled: hasCallback, type: 'auto.function.react.error_handler' } },
    );
    if (hasCallback) {
      callback(error, errorInfo, eventId);
    }
  };
}
