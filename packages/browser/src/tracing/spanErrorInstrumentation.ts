import {
  addGlobalErrorInstrumentationHandler,
  addGlobalUnhandledRejectionInstrumentationHandler,
  debug,
  getActiveSpan,
  getRootSpan,
  SPAN_STATUS_ERROR,
} from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';

/**
 * Ensure that global errors automatically set the active span status.
 */
export function registerSpanErrorInstrumentation(): void {
  addGlobalErrorInstrumentationHandler(setActiveRootSpanErrorStatus);
  addGlobalUnhandledRejectionInstrumentationHandler(setActiveRootSpanErrorStatus);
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
