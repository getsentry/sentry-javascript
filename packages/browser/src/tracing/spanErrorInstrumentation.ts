import { debug, getActiveSpan, getRootSpan, SPAN_STATUS_ERROR } from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';
import { addGlobalErrorHandler, addGlobalUnhandledRejectionHandler } from '../instrument/globalHandlers';

/**
 * Ensure that global errors automatically set the active span status.
 */
export function registerSpanErrorInstrumentation(): void {
  addGlobalErrorHandler(setActiveRootSpanErrorStatus);
  addGlobalUnhandledRejectionHandler(setActiveRootSpanErrorStatus);
}

function setActiveRootSpanErrorStatus(): void {
  const activeSpan = getActiveSpan();
  const rootSpan = activeSpan && getRootSpan(activeSpan);
  if (rootSpan) {
    const message = 'internal_error';
    DEBUG_BUILD && debug.log(`[Tracing] Root span: ${message} -> Global error occurred`);
    rootSpan.setStatus({ code: SPAN_STATUS_ERROR, message });
  }
}
