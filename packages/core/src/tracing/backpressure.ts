import type { Client } from '../client';
import { DEBUG_BUILD } from '../debug-build';
import type { EventDropReason } from '../types/clientreport';
import type { TransportMakeRequestResponse } from '../types/transport';
import { debug } from '../utils/debug-logger';
import { safeDateNow } from '../utils/randomSafeContext';
import { type RateLimits, updateRateLimits } from '../utils/ratelimit';

const HEALTH_CHECK_INTERVAL_MS = 10_000;
const MAX_DOWNSAMPLE_FACTOR = 10;

export interface BackpressureMonitor {
  onResponse(response: TransportMakeRequestResponse): void;
  onDroppedEvent(reason: EventDropReason): void;
}

/**
 * @private Private API with no semver guarantees!
 *
 * Lowers the sample rate of traces that the client starts while it is rate limited or drops events on a full buffer.
 *
 * The health check runs when a root span is sampled, at most once per interval, instead of on a timer, so clients that
 * never start a trace cost nothing and no timer outlives a client that is not closed.
 *
 * See https://develop.sentry.dev/sdk/telemetry/traces/backpressure/
 */
export function _INTERNAL_startBackpressureMonitor(client: Client): BackpressureMonitor {
  let rateLimits: RateLimits = {};
  let droppedSinceLastCheck = false;
  let nextHealthCheck = safeDateNow() + HEALTH_CHECK_INTERVAL_MS;
  let downsampleFactor = 0;

  function checkHealth(): void {
    const now = safeDateNow();
    if (now < nextHealthCheck) {
      return;
    }

    const isHealthy = !droppedSinceLastCheck && !Object.values(rateLimits).some(until => until > now);
    nextHealthCheck = now + HEALTH_CHECK_INTERVAL_MS;
    droppedSinceLastCheck = false;

    if (isHealthy) {
      DEBUG_BUILD && downsampleFactor && debug.log('[Backpressure] Healthy again, reverting to normal sampling.');
      downsampleFactor = 0;
    } else {
      downsampleFactor = Math.min(downsampleFactor + 1, MAX_DOWNSAMPLE_FACTOR);
      DEBUG_BUILD && debug.log(`[Backpressure] Unhealthy, downsampling with a factor of ${downsampleFactor}.`);
    }
  }

  client.on('afterSampling', (decision, parentSampled, sampleRand) => {
    checkHealth();

    const [sampled, configuredSampleRate] = decision;

    // An inherited decision is kept, so distributed traces stay whole.
    if (!downsampleFactor || !configuredSampleRate || parentSampled !== undefined) {
      return;
    }

    const sampleRate = configuredSampleRate / 2 ** downsampleFactor;
    decision[1] = sampleRate;
    if (sampled && sampleRand >= sampleRate) {
      decision[0] = false;
      decision[3] = 'backpressure';
    }
  });

  return {
    onResponse(response) {
      // Custom transports can resolve without a response.
      rateLimits = updateRateLimits(rateLimits, response || {});
    },
    onDroppedEvent(reason) {
      if (reason === 'queue_overflow' || reason === 'ratelimit_backoff') {
        droppedSinceLastCheck = true;
      }
    },
  };
}
