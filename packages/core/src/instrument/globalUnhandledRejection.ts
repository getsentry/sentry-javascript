import type { HandlerDataUnhandledRejection } from '../types/instrument';
import { GLOBAL_OBJ } from '../utils/worldwide';
import { addHandler, maybeInstrument, triggerHandlers } from './handlers';

/**
 * Add an instrumentation handler for when an unhandled promise rejection is captured.
 *
 * Use at your own risk, this might break without changelog notice, only used internally.
 * @hidden
 */
export function addGlobalUnhandledRejectionInstrumentationHandler(
  handler: (data: HandlerDataUnhandledRejection) => void,
): void {
  const type = 'unhandledrejection';
  addHandler(type, handler);
  maybeInstrument(type, instrumentUnhandledRejection);
}

/**
 * Trigger the global unhandled rejection instrumentation handlers for an `unhandledrejection` event, as if it had
 * just been dispatched on the global object. The CDN loader uses this to replay rejections it buffered before the SDK
 * was loaded.
 *
 * Use at your own risk, this might break without changelog notice, only used internally.
 * @hidden
 */
export function triggerGlobalUnhandledRejectionHandlers(event: unknown): void {
  triggerHandlers('unhandledrejection', event);
}

function instrumentUnhandledRejection(): void {
  GLOBAL_OBJ.addEventListener?.('unhandledrejection', triggerGlobalUnhandledRejectionHandlers);
}
