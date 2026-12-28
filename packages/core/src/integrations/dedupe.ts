import { DEBUG_BUILD } from '../debug-build';
import { defineIntegration } from '../integration';
import type { Scope } from '../scope';
import type { Event } from '../types/event';
import type { IntegrationFn } from '../types/integration';
import { debug } from '../utils/debug-logger';
import { getDedupeContext, isNeverSent } from '../utils/dedupeContext';
import { hasUnhandledException } from '../utils/misc';

const INTEGRATION_NAME = 'Dedupe' as const;

// The compared fields as JSON: the message and all exceptions, each with fingerprint and stack frames.
type SerializedEvent = [messageWithStack?: string, exceptionsWithStack?: string];

const _dedupeIntegration = (() => {
  // Strings instead of the event itself, so later processors and `beforeSend` cannot change them by mutating the event.
  let previousSerializedEvent: SerializedEvent = [];
  // Isolation scopes (e.g. requests) that already had a copy of the previous event.
  let previousEventScopes = new WeakSet<Scope>();

  return {
    name: INTEGRATION_NAME,
    processEvent(currentEvent, hint) {
      // We want to ignore any non-error type events, e.g. transactions or replays
      // These should never be deduped, and also not be compared against as the previous event.
      if (currentEvent.type) {
        return currentEvent;
      }

      const context = getDedupeContext(hint);
      const serializedEvent = _serializeEvent(currentEvent);
      if (_isSameEvent(serializedEvent, previousSerializedEvent)) {
        DEBUG_BUILD && debug.warn('Event dropped due to being a duplicate of previously captured event.');
        // A later copy in the same isolation scope cannot change the session status, unless it is unhandled.
        if (
          context?.mode === 'mark' &&
          (!previousEventScopes.has(context.isolationScope) || hasUnhandledException(currentEvent, hint))
        ) {
          previousEventScopes.add(context.isolationScope);
          context.isDuplicate = true;
          return currentEvent;
        }
        return null;
      }

      // An error that is never sent (e.g. sampled out) must not make a later copy of it a duplicate.
      if (!isNeverSent(hint)) {
        previousSerializedEvent = serializedEvent;
        previousEventScopes = new WeakSet(context ? [context.isolationScope] : []);
      }
      return currentEvent;
    },
  };
}) satisfies IntegrationFn;

/**
 * Drops an error or message event when it's the same as the previous one: same message or exception, same stack
 * trace and same fingerprint.
 */
export const dedupeIntegration = defineIntegration(_dedupeIntegration);

/** only exported for tests. */
export function _shouldDropEvent(currentEvent: Event, previousEvent?: Event): boolean {
  return _isSameEvent(_serializeEvent(currentEvent), previousEvent ? _serializeEvent(previousEvent) : []);
}

function _isSameEvent(serializedEvent: SerializedEvent, previousSerializedEvent: SerializedEvent): boolean {
  return serializedEvent.some((field, i) => field && field === previousSerializedEvent[i]);
}

function _serializeEvent(event: Event): SerializedEvent {
  const exceptions = event.exception?.values;
  try {
    const fingerprintAndFrames = JSON.stringify([
      event.fingerprint,
      exceptions?.map(({ stacktrace }) =>
        stacktrace?.frames?.map(frame => [frame.filename, frame.lineno, frame.colno, frame.function]),
      ),
    ]);
    return [
      event.message ? JSON.stringify(event.message) + fingerprintAndFrames : undefined,
      exceptions?.length
        ? JSON.stringify(exceptions.map(({ type, value }) => [type, value])) + fingerprintAndFrames
        : undefined,
    ];
  } catch {
    return [];
  }
}
