import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentScope, setCurrentClient, spanToJSON } from '../../../src';
import { createTransport } from '../../../src/transports/base';
import { getBackpressureDownsampleFactor } from '../../../src/tracing/backpressure';
import { getDynamicSamplingContextFromSpan } from '../../../src/tracing/dynamicSamplingContext';
import { startInactiveSpan, startSpan } from '../../../src/tracing/trace';
import type { Transport } from '../../../src/types/transport';
import { spanIsSampled } from '../../../src/utils/spanUtils';
import { resolvedSyncPromise } from '../../../src/utils/syncpromise';
import { getDefaultTestClientOptions, TestClient } from '../../mocks/client';
import { resetGlobals } from '../../testutils';

const HEALTH_CHECK_INTERVAL_MS = 10_000;

function makeClient({
  healthy,
  enableBackpressureHandling = true,
  withHealthCheck = true,
}: {
  healthy: { current: boolean };
  enableBackpressureHandling?: boolean;
  withHealthCheck?: boolean;
}): TestClient {
  const client = new TestClient(
    getDefaultTestClientOptions({
      dsn: 'https://public@o123.ingest.sentry.io/42',
      tracesSampleRate: 1,
      enableBackpressureHandling,
      transport: (): Transport => {
        const transport = createTransport({ recordDroppedEvent: () => undefined }, _ => resolvedSyncPromise({}));
        return withHealthCheck
          ? { ...transport, isHealthy: () => healthy.current }
          : { send: transport.send, flush: transport.flush };
      },
    }),
  );
  setCurrentClient(client);
  client.init();
  return client;
}

/** Reads the factor once to start the first interval, then runs `checks` health checks. */
function runHealthChecks(client: TestClient, checks: number): number {
  getBackpressureDownsampleFactor(client);
  for (let i = 0; i < checks; i++) {
    vi.advanceTimersByTime(HEALTH_CHECK_INTERVAL_MS);
    getBackpressureDownsampleFactor(client);
  }
  return getBackpressureDownsampleFactor(client);
}

describe('backpressure', () => {
  beforeEach(() => {
    resetGlobals();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('getBackpressureDownsampleFactor', () => {
    it('increases by one per health check while unhealthy', () => {
      const client = makeClient({ healthy: { current: false } });

      expect(runHealthChecks(client, 3)).toBe(3);
    });

    it('does not check health again before the interval has passed', () => {
      const client = makeClient({ healthy: { current: false } });
      runHealthChecks(client, 1);

      vi.advanceTimersByTime(HEALTH_CHECK_INTERVAL_MS - 1);

      expect(getBackpressureDownsampleFactor(client)).toBe(1);
    });

    it('stops at 10', () => {
      const client = makeClient({ healthy: { current: false } });

      expect(runHealthChecks(client, 15)).toBe(10);
    });

    it('resets to 0 on the first healthy check', () => {
      const healthy = { current: false };
      const client = makeClient({ healthy });
      runHealthChecks(client, 4);

      healthy.current = true;

      expect(runHealthChecks(client, 1)).toBe(0);
    });

    it('stays 0 when `enableBackpressureHandling` is off', () => {
      const client = makeClient({ healthy: { current: false }, enableBackpressureHandling: false });

      expect(runHealthChecks(client, 3)).toBe(0);
    });

    it('stays 0 when the transport has no health check', () => {
      const client = makeClient({ healthy: { current: false }, withHealthCheck: false });

      expect(runHealthChecks(client, 3)).toBe(0);
    });
  });

  describe('root span sampling', () => {
    function setSampleRand(sampleRand: number): void {
      getCurrentScope().setPropagationContext({ traceId: '12312012123120121231201212312012', sampleRand });
    }

    it('samples with the lowered rate and propagates it in the span and DSC', () => {
      const client = makeClient({ healthy: { current: false } });
      runHealthChecks(client, 1);
      setSampleRand(0.3);

      const span = startInactiveSpan({ name: 'GET /api/users' });

      expect(spanIsSampled(span)).toBe(true);
      expect(spanToJSON(span).attributes['sentry.sample_rate']).toBe(0.5);
      expect(getDynamicSamplingContextFromSpan(span).sample_rate).toBe('0.5');
    });

    it('records `backpressure` outcomes for a dropped root span and its children', () => {
      const client = makeClient({ healthy: { current: false } });
      runHealthChecks(client, 1);
      setSampleRand(0.7);
      const recordDroppedEvent = vi.spyOn(client, 'recordDroppedEvent');

      const root = startSpan({ name: 'GET /api/users' }, rootSpan => {
        startInactiveSpan({ name: 'db.query' }).end();
        return rootSpan;
      });

      expect(spanIsSampled(root)).toBe(false);
      expect(recordDroppedEvent.mock.calls).toEqual([
        ['backpressure', 'transaction'],
        ['backpressure', 'span'],
        ['backpressure', 'span'],
      ]);
    });

    it('records `sample_rate` when the configured rate alone drops the root span', () => {
      const client = makeClient({ healthy: { current: false } });
      client.getOptions().tracesSampleRate = 0.5;
      runHealthChecks(client, 1);
      setSampleRand(0.6);
      const recordDroppedEvent = vi.spyOn(client, 'recordDroppedEvent');

      startInactiveSpan({ name: 'GET /api/users' });

      expect(recordDroppedEvent.mock.calls).toEqual([
        ['sample_rate', 'transaction'],
        ['sample_rate', 'span'],
      ]);
    });

    it('keeps a sampling decision inherited from an upstream service', () => {
      const client = makeClient({ healthy: { current: false } });
      runHealthChecks(client, 10);
      getCurrentScope().setPropagationContext({
        traceId: '12312012123120121231201212312012',
        parentSpanId: '1121201211212012',
        sampled: true,
        sampleRand: 0.7,
        dsc: { sample_rate: '1' },
      });

      const span = startInactiveSpan({ name: 'GET /api/users' });

      expect(spanIsSampled(span)).toBe(true);
    });
  });
});
