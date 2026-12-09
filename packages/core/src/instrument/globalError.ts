import type { HandlerDataError } from '../types/instrument';
import { isErrorEvent } from '../utils/is';
import { GLOBAL_OBJ } from '../utils/worldwide';
import { addHandler, maybeInstrument, triggerHandlers } from './handlers';

// Vendored subset of the DOM `ErrorEvent`, as core can't depend on the DOM types
interface ErrorEventLike {
  message: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  error?: Error;
}

/**
 * Add an instrumentation handler for when an error is captured by the global error handler.
 *
 * Use at your own risk, this might break without changelog notice, only used internally.
 * @hidden
 */
export function addGlobalErrorInstrumentationHandler(handler: (data: HandlerDataError) => void): void {
  const type = 'error';
  addHandler(type, handler);
  maybeInstrument(type, instrumentError);
}

/**
 * Trigger the global error instrumentation handlers for an `error` event, as if it had just been dispatched on the
 * global object. The CDN loader uses this to replay errors it buffered before the SDK was loaded.
 *
 * Use at your own risk, this might break without changelog notice, only used internally.
 * @hidden
 */
export function triggerGlobalErrorHandlers(event: unknown): void {
  triggerHandlers('error', getHandlerDataFromEvent(event));
}

function getHandlerDataFromEvent(event: unknown): HandlerDataError {
  if (isErrorEvent(event)) {
    const { message, filename, lineno, colno, error } = event as ErrorEventLike;
    return { msg: message, url: filename, line: lineno, column: colno, error };
  }

  // `onerror` gets the event as its only argument for `error` events that are not an `ErrorEvent`
  return { msg: event as object };
}

function instrumentError(): void {
  GLOBAL_OBJ.addEventListener?.('error', triggerGlobalErrorHandlers);
}
