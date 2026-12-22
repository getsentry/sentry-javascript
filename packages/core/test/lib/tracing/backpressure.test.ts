import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureException, getCurrentScope, setCurrentClient, spanToJSON } from '../../../src';
import { ServerRuntimeClient } from '../../../src/server-runtime-client';
import { getDynamicSamplingContextFromSpan } from '../../../src/tracing/dynamicSamplingContext';
import { startInactiveSpan, startSpan } from '../../../src/tracing/trace';
import { createTransport } from '../../../src/transports/base';
import type { TransportMakeRequestResponse } from '../../../src/types/transport';
import { spanIsSampled } from '../../../src/utils/spanUtils';
import { resetGlobals } from '../../testutils';

const HEALTH_CHECK_INTERVAL_MS = 10_000;
const TRACE_ID = '12312012123120121231201212312012';

function rateLimitedFor(seconds: number): TransportMakeRequestResponse {
  return {
    statusCode: 429,
    headers: { 'x-sentry-rate-limits': `${seconds}:transaction;span:organization`, 'retry-after': null },
  };
}

function initClient({
  respond = () => Promise.resolve({ statusCode: 200 }),
  ...options
}: {
  respond?: () => Promise<TransportMakeRequestResponse>;
  bufferSize?: number;
  enableBackpressureHandling?: boolean;
  tracesSampleRate?: number;
} = {}): ServerRuntimeClient {
  const client = new ServerRuntimeClient({
    dsn: 'https://public@o123.ingest.sentry.io/42',
    integrations: [],
    stackParser: () => [],
    sendClientReports: true,
    traceLifecycle: 'static',
    tracesSampleRate: 1,
    enableBackpressureHandling: true,
    transport: transportOptions =>
      createTransport({ ...transportOptions, bufferSize: options.bufferSize }, () => respond()),
    ...options,
  });
  setCurrentClient(client);
  client.init();
  return client;
}

async function sendError(): Promise<void> {
  captureException(new Error('Payment failed'));
  await vi.advanceTimersByTimeAsync(0);
}

function startRootSpan(sampleRand = 0): ReturnType<typeof startInactiveSpan> {
  getCurrentScope().setPropagationContext({ traceId: TRACE_ID, sampleRand });
  return startInactiveSpan({ name: 'GET /api/users' });
}

function getSampleRate(): unknown {
  return spanToJSON(startRootSpan()).attributes['sentry.sample_rate'];
}

async function runHealthChecks(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await vi.advanceTimersByTimeAsync(HEALTH_CHECK_INTERVAL_MS);
    startRootSpan();
  }
}

describe('backpressure handling', () => {
  beforeEach(() => {
    resetGlobals();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('halves the sample rate per health check while rate limited, and restores it after', async () => {
    initClient({ respond: () => Promise.resolve(rateLimitedFor(25)) });
    await sendError();

    const rates = [getSampleRate()];
    for (let i = 0; i < 3; i++) {
      await runHealthChecks(1);
      rates.push(getSampleRate());
    }

    expect(rates).toEqual([1, 0.5, 0.25, 1]);
  });

  it('lowers the sample rate to 1/1024 at most', async () => {
    initClient({ respond: () => Promise.resolve(rateLimitedFor(3600)) });
    await sendError();

    await runHealthChecks(15);

    expect(getSampleRate()).toBe(1 / 1024);
  });

  it('lowers the sample rate when the transport buffer overflowed since the last health check', async () => {
    initClient({ bufferSize: 1, respond: () => new Promise(() => {}) });
    await sendError();
    await sendError();

    await runHealthChecks(1);
    const rateAfterOverflow = getSampleRate();
    await runHealthChecks(1);

    expect(rateAfterOverflow).toBe(0.5);
    expect(getSampleRate()).toBe(1);
  });

  it('keeps the sample rate when `enableBackpressureHandling` is off', async () => {
    initClient({ enableBackpressureHandling: false, respond: () => Promise.resolve(rateLimitedFor(3600)) });
    await sendError();

    await runHealthChecks(3);

    expect(getSampleRate()).toBe(1);
  });

  describe('while the sample rate is halved', () => {
    async function initUnhealthyClient(tracesSampleRate = 1): Promise<ServerRuntimeClient> {
      const client = initClient({ tracesSampleRate, respond: () => Promise.resolve(rateLimitedFor(3600)) });
      await sendError();
      await runHealthChecks(1);
      return client;
    }

    it('propagates the lowered rate in the DSC', async () => {
      await initUnhealthyClient();

      const span = startRootSpan(0.3);

      expect(spanIsSampled(span)).toBe(true);
      expect(getDynamicSamplingContextFromSpan(span).sample_rate).toBe('0.5');
    });

    it('records `backpressure` outcomes for a dropped root span and its descendants', async () => {
      const client = await initUnhealthyClient();
      const recordDroppedEvent = vi.spyOn(client, 'recordDroppedEvent');
      getCurrentScope().setPropagationContext({ traceId: TRACE_ID, sampleRand: 0.7 });

      startSpan({ name: 'GET /api/users' }, () => {
        startSpan({ name: 'load users' }, () => {
          startInactiveSpan({ name: 'SELECT * FROM users' });
        });
      });

      expect(recordDroppedEvent.mock.calls).toEqual([
        ['backpressure', 'transaction'],
        ['backpressure', 'span'],
        ['backpressure', 'span'],
        ['backpressure', 'span'],
      ]);
    });

    it('records `sample_rate` outcomes when the configured rate alone drops the root span', async () => {
      const client = await initUnhealthyClient(0.5);
      const recordDroppedEvent = vi.spyOn(client, 'recordDroppedEvent');

      startRootSpan(0.6);

      expect(recordDroppedEvent.mock.calls).toEqual([
        ['sample_rate', 'transaction'],
        ['sample_rate', 'span'],
      ]);
    });

    it('keeps a sampling decision inherited from an upstream service', async () => {
      await initUnhealthyClient();
      getCurrentScope().setPropagationContext({
        traceId: TRACE_ID,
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
