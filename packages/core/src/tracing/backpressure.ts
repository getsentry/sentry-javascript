import type { Client } from '../client';
import { DEBUG_BUILD } from '../debug-build';
import { debug } from '../utils/debug-logger';
import { safeDateNow } from '../utils/randomSafeContext';

const HEALTH_CHECK_INTERVAL_MS = 10_000;
const MAX_DOWNSAMPLE_FACTOR = 10;

const downsampleFactorGetters = new WeakMap<Client, () => number>();

/**
 * Returns the exponent `n` by which the trace sample rate is divided (`rate / 2^n`) while the client is unhealthy.
 */
export function getBackpressureDownsampleFactor(client: Client): number {
  return downsampleFactorGetters.get(client)?.() || 0;
}

/**
 * Starts backpressure handling for a client.
 *
 * The health check runs on read, at most once per interval, instead of on a timer, so clients that never start a
 * trace cost nothing and no timer outlives a client that is not closed.
 *
 * See https://develop.sentry.dev/sdk/telemetry/traces/backpressure/
 */
export function startBackpressureMonitor(client: Client): void {
  let nextHealthCheck = safeDateNow() + HEALTH_CHECK_INTERVAL_MS;
  let downsampleFactor = 0;

  downsampleFactorGetters.set(client, () => {
    const transport = client.getTransport();
    const now = safeDateNow();
    if (!transport?.isHealthy || now < nextHealthCheck) {
      return downsampleFactor;
    }

    nextHealthCheck = now + HEALTH_CHECK_INTERVAL_MS;
    if (transport.isHealthy()) {
      if (downsampleFactor) {
        DEBUG_BUILD && debug.log('[Backpressure] Healthy again, reverting to normal sampling.');
      }
      downsampleFactor = 0;
    } else {
      downsampleFactor = Math.min(downsampleFactor + 1, MAX_DOWNSAMPLE_FACTOR);
      DEBUG_BUILD && debug.log(`[Backpressure] Unhealthy, downsampling with a factor of ${downsampleFactor}.`);
    }
    return downsampleFactor;
  });
}
