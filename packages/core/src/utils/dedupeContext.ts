import type { Scope } from '../scope';
import type { EventHint } from '../types/event';

/**
 * How the Dedupe integration treats a duplicate error. The client sets it before event processors run.
 *
 * - `drop`: Dedupe drops the duplicate, like any other event processor.
 * - `mark`: The duplicate can still change a session. If it is the first copy in its isolation scope (e.g. request), or
 *   if it is unhandled, Dedupe marks it and keeps it, so that it runs through all event processors and `beforeSend`.
 *   The client drops it after the session update, like a sampled-out error.
 */
export type DedupeContext =
  | { mode: 'drop'; isolationScope: Scope }
  | { mode: 'mark'; isolationScope: Scope; isDuplicate: boolean };

const dedupeContexts = new WeakMap<EventHint, DedupeContext>();
const neverSentErrors = new WeakSet<EventHint>();

/** Sets how the Dedupe integration treats the error event of this hint if it is a duplicate. */
export function setDedupeContext(hint: EventHint, context: DedupeContext): void {
  dedupeContexts.set(hint, context);
}

/** Gets how the Dedupe integration treats the error event of this hint if it is a duplicate. */
export function getDedupeContext(hint: EventHint): DedupeContext | undefined {
  return dedupeContexts.get(hint);
}

/** Whether the Dedupe integration marked the error event of this hint as a duplicate. */
export function isMarkedDuplicate(hint: EventHint): boolean {
  const context = dedupeContexts.get(hint);
  return context?.mode === 'mark' && context.isDuplicate;
}

/**
 * Tells the Dedupe integration that the error event of this hint is never sent (e.g. it is sampled out).
 *
 * Dedupe still treats the error as a duplicate if it is one, so sampling does not change which errors run `beforeSend`
 * and count in sessions. But Dedupe does not remember the error, so a later copy that is sent is not a duplicate of it.
 */
export function markAsNeverSent(hint: EventHint): void {
  neverSentErrors.add(hint);
}

/** Whether the client marked the error event of this hint as never sent. */
export function isNeverSent(hint: EventHint): boolean {
  return neverSentErrors.has(hint);
}
