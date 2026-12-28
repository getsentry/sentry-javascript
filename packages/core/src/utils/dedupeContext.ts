import type { EventHint } from '../types/event';

const neverSentErrors = new WeakSet<EventHint>();

/**
 * Tells the Dedupe integration that the error event of this hint is never sent (e.g. it is sampled out).
 *
 * Dedupe still drops the error if it repeats the previous error, so sampling does not change which errors run
 * `beforeSend` and count in sessions. But an error that is sent is never a duplicate of this error.
 */
export function markAsNeverSent(hint: EventHint): void {
  neverSentErrors.add(hint);
}

/** Whether the client marked the error event of this hint as never sent. */
export function isNeverSent(hint: EventHint): boolean {
  return neverSentErrors.has(hint);
}
