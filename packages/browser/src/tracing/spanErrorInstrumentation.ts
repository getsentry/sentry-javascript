import {
  addGlobalErrorInstrumentationHandler,
  addGlobalUnhandledRejectionInstrumentationHandler,
  debug,
  getActiveSpan,
  getRootSpan,
  SPAN_STATUS_ERROR,
} from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';

let errorsInstrumented = false;

/** Only exposed for testing */
export function _resetErrorsInstrumented(): void {
  errorsInstrumented = false;
}

/**
 * Ensure that global errors automatically set the active span status.
 */
export function registerSpanErrorInstrumentation(): void {
  if (errorsInstrumented) {
    return;
  }

  errorsInstrumented = true;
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
