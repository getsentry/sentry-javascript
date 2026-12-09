import type { HandlerDataError, HandlerDataUnhandledRejection } from '@sentry/core';
import { addHandler, isErrorEvent, maybeInstrument, triggerHandlers } from '@sentry/core';
import { WINDOW } from '../helpers';

// `@sentry/browser` also runs where the global object is no `EventTarget`, such as test environments in Node.js
const globalObject = WINDOW as Partial<Pick<Window, 'addEventListener'>>;

/**
 * Add a handler for errors that reach the global `error` event.
 *
 * @hidden
 */
export function addGlobalErrorHandler(handler: (data: HandlerDataError) => void): void {
  addHandler('error', handler);
  maybeInstrument('error', () => globalObject.addEventListener?.('error', triggerGlobalErrorHandlers));
}

/**
 * Add a handler for rejections that reach the global `unhandledrejection` event.
 *
 * @hidden
 */
export function addGlobalUnhandledRejectionHandler(handler: (data: HandlerDataUnhandledRejection) => void): void {
  addHandler('unhandledrejection', handler);
  maybeInstrument('unhandledrejection', () =>
    globalObject.addEventListener?.('unhandledrejection', triggerGlobalUnhandledRejectionHandlers),
  );
}

/**
 * Trigger the global error handlers for an `error` event, as if it had just been dispatched on the global object.
 * The CDN loader uses this to replay errors it buffered before the SDK was loaded.
 *
 * @hidden
 */
export function triggerGlobalErrorHandlers(event: Event): void {
  triggerHandlers('error', getHandlerDataFromErrorEvent(event));
}

/**
 * Trigger the global unhandled rejection handlers for an `unhandledrejection` event, as if it had just been
 * dispatched on the global object. The CDN loader uses this to replay rejections it buffered before the SDK was loaded.
 *
 * @hidden
 */
export function triggerGlobalUnhandledRejectionHandlers(event: Event): void {
  triggerHandlers('unhandledrejection', event);
}

function getHandlerDataFromErrorEvent(event: Event): HandlerDataError {
  if (isErrorEvent(event)) {
    const { message, filename, lineno, colno, error } = event as ErrorEvent;
    return { msg: message, url: filename, line: lineno, column: colno, error };
  }

  // `onerror` gets the event as its only argument for `error` events that are not an `ErrorEvent`
  return { msg: event };
}
