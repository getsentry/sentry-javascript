import type { HandlerDataError, HandlerDataUnhandledRejection } from '@sentry/core';
import { debug, getFunctionName, isErrorEvent } from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';
import { WINDOW } from '../helpers';

type Handler<Data> = (data: Data) => void;

// `@sentry/browser` also runs where the global object is no `EventTarget`, such as test environments in Node.js
const globalObject = WINDOW as Partial<Pick<Window, 'addEventListener'>>;

const errorHandlers: Handler<HandlerDataError>[] = [];
const unhandledRejectionHandlers: Handler<HandlerDataUnhandledRejection>[] = [];

/**
 * Add a handler for errors that reach the global `error` event.
 *
 * @hidden
 */
export function addGlobalErrorHandler(handler: Handler<HandlerDataError>): void {
  errorHandlers.push(handler);
  if (errorHandlers.length === 1) {
    globalObject.addEventListener?.('error', triggerGlobalErrorHandlers);
  }
}

/**
 * Add a handler for rejections that reach the global `unhandledrejection` event.
 *
 * @hidden
 */
export function addGlobalUnhandledRejectionHandler(handler: Handler<HandlerDataUnhandledRejection>): void {
  unhandledRejectionHandlers.push(handler);
  if (unhandledRejectionHandlers.length === 1) {
    globalObject.addEventListener?.('unhandledrejection', triggerGlobalUnhandledRejectionHandlers);
  }
}

/**
 * Trigger the global error handlers for an `error` event, as if it had just been dispatched on the global object.
 * The CDN loader uses this to replay errors it buffered before the SDK was loaded.
 *
 * @hidden
 */
export function triggerGlobalErrorHandlers(event: Event): void {
  callHandlers(errorHandlers, getHandlerDataFromErrorEvent(event));
}

/**
 * Trigger the global unhandled rejection handlers for an `unhandledrejection` event, as if it had just been
 * dispatched on the global object. The CDN loader uses this to replay rejections it buffered before the SDK was loaded.
 *
 * @hidden
 */
export function triggerGlobalUnhandledRejectionHandlers(event: Event): void {
  callHandlers(unhandledRejectionHandlers, event);
}

function getHandlerDataFromErrorEvent(event: Event): HandlerDataError {
  if (isErrorEvent(event)) {
    const { message, filename, lineno, colno, error } = event as ErrorEvent;
    return { msg: message, url: filename, line: lineno, column: colno, error };
  }

  // `onerror` gets the event as its only argument for `error` events that are not an `ErrorEvent`
  return { msg: event };
}

function callHandlers<Data>(handlers: Handler<Data>[], data: Data): void {
  for (const handler of handlers) {
    try {
      handler(data);
    } catch (e) {
      DEBUG_BUILD && debug.error(`Error while calling global handler ${getFunctionName(handler)}:`, e);
    }
  }
}
