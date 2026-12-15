import { DEBUG_BUILD } from '../debug-build';
import { defineIntegration } from '../integration';
import type { Event } from '../types/event';
import type { IntegrationFn } from '../types/integration';
import { debug } from '../utils/debug-logger';
import { getFramesFromEvent } from '../utils/stacktrace';

const INTEGRATION_NAME = 'Dedupe' as const;

// The compared fields as JSON: the message and the first exception, each with fingerprint and stack frames.
type SerializedEvent = [messageWithStack?: string, exceptionWithStack?: string];

const _dedupeIntegration = (() => {
  // Strings instead of the event itself, so later processors and `beforeSend` cannot change them by mutating the event.
  let previousSerializedEvent: SerializedEvent = [];

  return {
    name: INTEGRATION_NAME,
    processEvent(currentEvent) {
      // We want to ignore any non-error type events, e.g. transactions or replays
      // These should never be deduped, and also not be compared against as the previous event.
      if (currentEvent.type) {
        return currentEvent;
      }

      const serializedEvent = _serializeEvent(currentEvent);
      if (_isSameEvent(serializedEvent, previousSerializedEvent)) {
        DEBUG_BUILD && debug.warn('Event dropped due to being a duplicate of previously captured event.');
        return null;
      }

      previousSerializedEvent = serializedEvent;
      return currentEvent;
    },
  };
}) satisfies IntegrationFn;

/**
 * Drops an error or message event if it is equal to the previous error or message event.
 * Two events are equal if they have the same message (or the same exception type and value),
 * the same stack trace and the same fingerprint.
 *
 * A repeated `captureException` of the same error object is dropped by the client, also without
 * this integration (see `checkOrSetAlreadyCaught`).
 */
export const dedupeIntegration = /* @__PURE__ */ defineIntegration(_dedupeIntegration);

/** only exported for tests. */
export function _shouldDropEvent(currentEvent: Event, previousEvent?: Event): boolean {
  return _isSameEvent(_serializeEvent(currentEvent), previousEvent ? _serializeEvent(previousEvent) : []);
}

function _isSameEvent(serializedEvent: SerializedEvent, previousSerializedEvent: SerializedEvent): boolean {
  return serializedEvent.some((field, i) => field && field === previousSerializedEvent[i]);
}

function _serializeEvent(event: Event): SerializedEvent {
  const exception = event.exception?.values?.[0];
  try {
    const fingerprintAndFrames = JSON.stringify([
      event.fingerprint,
      getFramesFromEvent(event)?.map(frame => [frame.filename, frame.lineno, frame.colno, frame.function]),
    ]);
    return [
      event.message ? JSON.stringify(event.message) + fingerprintAndFrames : undefined,
      exception ? JSON.stringify([exception.type, exception.value]) + fingerprintAndFrames : undefined,
    ];
  } catch {
    return [];
  }
}
