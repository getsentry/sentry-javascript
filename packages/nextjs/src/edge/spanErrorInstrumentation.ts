import { debug, getActiveSpan, getRootSpan, GLOBAL_OBJ, SPAN_STATUS_ERROR } from '@sentry/core';
import { DEBUG_BUILD } from '../common/debug-build';

type EdgeGlobal = typeof GLOBAL_OBJ & {
  addEventListener?: (type: 'error' | 'unhandledrejection', listener: () => void) => void;
};

let errorsInstrumented = false;

/** Only exposed for testing */
export function _resetErrorsInstrumented(): void {
  errorsInstrumented = false;
}

/**
 * Ensure that uncaught errors and unhandled rejections in the Edge runtime set the status of the active root span.
 */
export function registerEdgeSpanErrorInstrumentation(): void {
  if (errorsInstrumented) {
    return;
  }

  errorsInstrumented = true;
  // Next.js' Edge sandbox already adds its own `error` and `unhandledrejection` listeners, so adding ours does not
  // change what happens to the process on an uncaught error.
  const edgeGlobal = GLOBAL_OBJ as EdgeGlobal;
  edgeGlobal.addEventListener?.('error', setActiveRootSpanErrorStatus);
  edgeGlobal.addEventListener?.('unhandledrejection', setActiveRootSpanErrorStatus);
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
