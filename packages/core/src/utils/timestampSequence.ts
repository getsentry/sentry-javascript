import { SENTRY_TIMESTAMP_SEQUENCE } from '@sentry/conventions/attributes';

let _sequenceNumber = 0;
let _previousTimestampMs: number | undefined;

/**
 * Returns the `sentry.timestamp.sequence` attribute entry for a serialized telemetry item.
 *
 * The sequence number starts at 0 and increments by 1 for each item captured.
 * It resets to 0 when the current item's integer millisecond timestamp differs
 * from the previous item's integer millisecond timestamp.
 *
 * @param timestampInSeconds - The timestamp of the telemetry item in seconds.
 */
export function getSequenceAttribute(timestampInSeconds: number): {
  key: string;
  value: { value: number; type: 'integer' };
} {
  const nowMs = Math.floor(timestampInSeconds * 1000);

  if (_previousTimestampMs !== undefined && nowMs !== _previousTimestampMs) {
    _sequenceNumber = 0;
  }

  const value = _sequenceNumber;
  _sequenceNumber++;
  _previousTimestampMs = nowMs;

  return {
    key: SENTRY_TIMESTAMP_SEQUENCE,
    value: { value, type: 'integer' },
  };
}

/**
 * Resets the sequence number state. Only exported for testing purposes.
 */
// oxlint-disable-next-line sdk/no-internal-prefix-exports
export function _INTERNAL_resetSequenceNumber(): void {
  _sequenceNumber = 0;
  _previousTimestampMs = undefined;
}
