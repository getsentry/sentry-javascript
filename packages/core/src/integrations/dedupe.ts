import { DEBUG_BUILD } from '../debug-build';
import { defineIntegration } from '../integration';
import type { Event } from '../types/event';
import type { Exception } from '../types/exception';
import type { IntegrationFn } from '../types/integration';
import type { StackFrame } from '../types/stackframe';
import { debug } from '../utils/debug-logger';
import { getFramesFromEvent } from '../utils/stacktrace';

const INTEGRATION_NAME = 'Dedupe' as const;

// The compared fields as JSON: the message with fingerprint and stack frames, and every exception.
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

function _serializeFrames(frames: StackFrame[] | undefined): Array<[string?, number?, number?, string?]> | undefined {
  return frames?.map(frame => [frame.filename, frame.lineno, frame.colno, frame.function]);
}

function _serializeExceptions(values: Exception[]): string {
  // Linked errors put the cause first, so comparing only values[0] misses the captured error.
  // Read frames per exception: a cause with no stack must not hide the frames of the others.
  return JSON.stringify(
    values.map(exception => [exception.type, exception.value, _serializeFrames(exception.stacktrace?.frames)]),
  );
}

function _serializeEvent(event: Event): SerializedEvent {
  const exceptions = event.exception?.values;
  try {
    const fingerprintAndFrames = JSON.stringify([
      event.fingerprint,
      getFramesFromEvent(event)?.map(frame => [frame.filename, frame.lineno, frame.colno, frame.function]),
    ]);
    return [
      event.message ? JSON.stringify(event.message) + fingerprintAndFrames : undefined,
      exceptions?.length ? _serializeExceptions(exceptions) + JSON.stringify(event.fingerprint) : undefined,
    ];
  } catch {
    return [];
  }
}
