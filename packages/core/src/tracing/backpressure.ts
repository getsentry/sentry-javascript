import type { Client } from '../client';
import { DEBUG_BUILD } from '../debug-build';
import { debug } from '../utils/debug-logger';
import { safeDateNow } from '../utils/randomSafeContext';

const HEALTH_CHECK_INTERVAL_MS = 10_000;
const MAX_DOWNSAMPLE_FACTOR = 10;

interface BackpressureState {
  nextHealthCheck: number;
  downsampleFactor: number;
}

const backpressureStates = new WeakMap<Client, BackpressureState>();

/**
 * Returns the exponent `n` by which the trace sample rate is divided (`rate / 2^n`) while the client is unhealthy.
 *
 * The health check runs on read, at most once per interval, instead of on a timer, so clients that never start a
 * trace cost nothing and no timer outlives a client that is not closed.
 *
 * See https://develop.sentry.dev/sdk/telemetry/traces/backpressure/
 */
export function getBackpressureDownsampleFactor(client: Client): number {
  const transport = client.getTransport();
  if (!client.getOptions().enableBackpressureHandling || !transport?.isHealthy) {
    return 0;
  }

  const now = safeDateNow();
  const state = backpressureStates.get(client);
  if (!state) {
    backpressureStates.set(client, { nextHealthCheck: now + HEALTH_CHECK_INTERVAL_MS, downsampleFactor: 0 });
    return 0;
  }

  if (now >= state.nextHealthCheck) {
    state.nextHealthCheck = now + HEALTH_CHECK_INTERVAL_MS;
    if (transport.isHealthy()) {
      if (state.downsampleFactor) {
        DEBUG_BUILD && debug.log('[Backpressure] Health check positive, reverting to normal sampling.');
      }
      state.downsampleFactor = 0;
    } else {
      state.downsampleFactor = Math.min(state.downsampleFactor + 1, MAX_DOWNSAMPLE_FACTOR);
      DEBUG_BUILD &&
        debug.log(`[Backpressure] Health check negative, downsampling with a factor of ${state.downsampleFactor}.`);
    }
  }

  return state.downsampleFactor;
}
