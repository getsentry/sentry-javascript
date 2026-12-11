import { DEBUG_BUILD } from '../debug-build';
import { defineIntegration } from '../integration';
import type { Event } from '../types/event';
import type { IntegrationFn } from '../types/integration';
import { debug } from '../utils/debug-logger';
import { fnv1a32 } from '../utils/hash';
import { getFramesFromEvent } from '../utils/stacktrace';

const INTEGRATION_NAME = 'Dedupe' as const;

type EventHashes = [messageHash?: string, exceptionHash?: string];

const _dedupeIntegration = (() => {
  // Hashes instead of the event itself, so later processors and `beforeSend` cannot change them by mutating the event.
  let previousEventHashes: EventHashes = [];

  return {
    name: INTEGRATION_NAME,
    processEvent(currentEvent) {
      // We want to ignore any non-error type events, e.g. transactions or replays
      // These should never be deduped, and also not be compared against as _previousEvent.
      if (currentEvent.type) {
        return currentEvent;
      }

      const eventHashes = _getEventHashes(currentEvent);
      if (_isSameEvent(eventHashes, previousEventHashes)) {
        DEBUG_BUILD && debug.warn('Event dropped due to being a duplicate of previously captured event.');
        return null;
      }

      previousEventHashes = eventHashes;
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
export const dedupeIntegration = defineIntegration(_dedupeIntegration);

/** only exported for tests. */
export function _shouldDropEvent(currentEvent: Event, previousEvent?: Event): boolean {
  return _isSameEvent(_getEventHashes(currentEvent), previousEvent ? _getEventHashes(previousEvent) : []);
}

function _isSameEvent(eventHashes: EventHashes, previousEventHashes: EventHashes): boolean {
  return eventHashes.some((hash, i) => hash && hash === previousEventHashes[i]);
}

/**
 * Returns a hash of the message and one of the first exception, both covering fingerprint and stack trace.
 * Unlike the event, the hashes stay small, however long the stack trace is.
 */
function _getEventHashes(event: Event): EventHashes {
  const exception = event.exception?.values?.[0];
  try {
    const fingerprintAndFrames = JSON.stringify([
      event.fingerprint,
      getFramesFromEvent(event)?.map(frame => [frame.filename, frame.lineno, frame.colno, frame.function]),
    ]);
    return [
      event.message ? fnv1a32(JSON.stringify(event.message) + fingerprintAndFrames) : undefined,
      exception ? fnv1a32(JSON.stringify([exception.type, exception.value]) + fingerprintAndFrames) : undefined,
    ];
  } catch {
    return [];
  }
}
