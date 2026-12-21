import { trace } from '@opentelemetry/api';
import type { Envelope, SerializedCheckIn } from '@sentry/core';
import { getMainCarrier, GLOBAL_OBJ, startSpan, withIsolationScope } from '@sentry/core';
import { afterEach, describe, expect, it } from 'vitest';
import { init } from '../../src/server';

const globalWithVercelCrons = GLOBAL_OBJ as typeof GLOBAL_OBJ & { _sentryVercelCronsConfig?: string };

const CRON_PATH = '/api/cron/cleanup';
const CRON_SCHEDULE = '0 * * * *';
const CRONS_JSON = JSON.stringify([{ path: CRON_PATH, schedule: CRON_SCHEDULE }]);
const MAX_RUNTIME_MINUTES = 720;

/** Starts the SDK and returns the check-ins that it sends. */
function setUpClient(tracesSampleRate: number): SerializedCheckIn[] {
  const checkIns: SerializedCheckIn[] = [];
  init({
    dsn: 'https://public@dsn.ingest.sentry.io/1337',
    tracesSampleRate,
    transport: () => ({
      send: async (envelope: Envelope) => {
        for (const [itemHeaders, payload] of envelope[1]) {
          if (itemHeaders.type === 'check_in') {
            checkIns.push(payload as SerializedCheckIn);
          }
        }
        return {};
      },
      flush: async () => true,
    }),
  });
  return checkIns;
}

/** Runs the `BaseServer.handleRequest` span of a cron request. Like Next.js, it sets only `http.status_code`. */
function handleCronRequest({
  rootSpanType = 'BaseServer.handleRequest',
  statusCode = 200,
}: { rootSpanType?: string; statusCode?: number } = {}): void {
  withIsolationScope(isolationScope => {
    isolationScope.setSDKProcessingMetadata({
      normalizedRequest: {
        method: 'GET',
        url: `https://my-app.vercel.app${CRON_PATH}`,
        headers: { 'user-agent': 'vercel-cron/1.0' },
      },
    });
    trace
      .getTracer('next.js')
      .startActiveSpan(
        `GET ${CRON_PATH}`,
        { attributes: { 'next.span_type': rootSpanType, 'http.method': 'GET' } },
        span => {
          span.setAttribute('http.status_code', statusCode);
          span.end();
        },
      );
  });
}

function statuses(checkIns: SerializedCheckIn[]): string[] {
  return checkIns.map(checkIn => checkIn.status);
}

describe('Vercel crons monitoring', () => {
  afterEach(() => {
    delete globalWithVercelCrons._sentryVercelCronsConfig;
    getMainCarrier().__SENTRY__ = undefined;
  });

  it('sends one check-in pair for a cron request that is not sampled', () => {
    globalWithVercelCrons._sentryVercelCronsConfig = CRONS_JSON;
    const checkIns = setUpClient(0);

    handleCronRequest();

    expect(statuses(checkIns)).toEqual(['in_progress', 'ok']);
    expect(checkIns[1]?.check_in_id).toBe(checkIns[0]?.check_in_id);
    expect(checkIns[0]?.monitor_slug).toBe(CRON_PATH);
    expect(checkIns[0]?.monitor_config).toEqual({
      max_runtime: MAX_RUNTIME_MINUTES,
      schedule: { type: 'crontab', value: CRON_SCHEDULE },
    });
  });

  it.each([
    ['redirect', 308],
    ['client error', 401],
  ])('sends an error check-in for a %s response', (_, statusCode) => {
    globalWithVercelCrons._sentryVercelCronsConfig = CRONS_JSON;
    const checkIns = setUpClient(0);

    handleCronRequest({ statusCode });

    expect(statuses(checkIns)).toEqual(['in_progress', 'error']);
  });

  it('monitors cron jobs that the build injects after `init()`', () => {
    const checkIns = setUpClient(0);
    globalWithVercelCrons._sentryVercelCronsConfig = CRONS_JSON;

    handleCronRequest();

    expect(statuses(checkIns)).toEqual(['in_progress', 'ok']);
  });

  it('sends one check-in pair when the Next.js span is a child of an http.server span', () => {
    globalWithVercelCrons._sentryVercelCronsConfig = CRONS_JSON;
    const checkIns = setUpClient(1);

    // The root span that a custom `httpIntegration` starts.
    startSpan({ name: `GET ${CRON_PATH}`, op: 'http.server' }, () => handleCronRequest());

    expect(statuses(checkIns)).toEqual(['in_progress', 'ok']);
  });

  it('sends no check-in for the proxy run of a cron request', () => {
    globalWithVercelCrons._sentryVercelCronsConfig = CRONS_JSON;
    const checkIns = setUpClient(1);

    handleCronRequest({ rootSpanType: 'Next.request' });

    expect(checkIns).toEqual([]);
  });
});
