import { context, trace } from '@opentelemetry/api';
import type { RequestEventData, Span } from '@sentry/core';
import {
  getCurrentScope,
  GLOBAL_OBJ,
  setCurrentClient,
  spanToJSON,
  startNewTrace,
  startSpan,
  withIsolationScope,
} from '@sentry/core';
import { SentryTracerProvider } from '@sentry/opentelemetry';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDefaultTestClientOptions, TestClient } from '../../../server-utils/test/mocks/client';
import { addNextjsServerSpanHooks } from '../../src/server/serverSpanHooks';

const globalWithVercelCrons = GLOBAL_OBJ as typeof GLOBAL_OBJ & { _sentryVercelCronsConfig?: string };

const CHECK_IN_ID = 'b5d5b5c7a3a74d4e9b0d2b8c1d1e2f3a';
const CRON_PATH = '/api/cron/example';
const MONITOR_CONFIG = { maxRuntime: 720, schedule: { type: 'crontab', value: '0 * * * *' } };

function setUpClient(tracesSampleRate: number, cronPath = CRON_PATH): ReturnType<typeof vi.fn> {
  globalWithVercelCrons._sentryVercelCronsConfig = JSON.stringify([{ path: cronPath, schedule: '0 * * * *' }]);

  const client = new TestClient(
    getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337', tracesSampleRate }),
  );
  setCurrentClient(client);
  client.init();
  addNextjsServerSpanHooks(client);

  const captureCheckIn = vi.fn(() => CHECK_IN_ID);
  Object.assign(client, { captureCheckIn });
  return captureCheckIn;
}

/** Starts and ends the spans of a route handler request like Next.js: only the route span starts with `next.route`. */
function handleRequest({
  path = CRON_PATH,
  route = CRON_PATH,
  userAgent = 'vercel-cron/1.0',
  statusCode = 200,
  rootSpanType = 'BaseServer.handleRequest',
}: {
  path?: string;
  route?: string;
  userAgent?: string;
  statusCode?: number;
  rootSpanType?: string;
} = {}): Span {
  const normalizedRequest: RequestEventData = {
    method: 'GET',
    url: `https://my-app.vercel.app${path}`,
    headers: { 'user-agent': userAgent },
  };

  return withIsolationScope(isolationScope => {
    isolationScope.setSDKProcessingMetadata({ normalizedRequest });
    return startNewTrace(() =>
      startSpan(
        { name: `GET ${path}`, attributes: { 'next.span_type': rootSpanType, 'http.method': 'GET' } },
        rootSpan => {
          new SentryTracerProvider()
            .getTracer('next.js')
            .startSpan(
              `executing api route (app) ${route}`,
              { attributes: { 'next.span_type': 'AppRouteRouteHandlers.runHandler', 'next.route': route } },
              trace.setSpan(context.active(), rootSpan as Parameters<typeof trace.setSpan>[1]),
            )
            .end();
          rootSpan.setAttribute('http.status_code', statusCode);
          return rootSpan;
        },
      ),
    );
  });
}

describe('Vercel crons monitoring', () => {
  afterEach(() => {
    delete globalWithVercelCrons._sentryVercelCronsConfig;
    getCurrentScope().setClient(undefined);
  });

  it.each([
    ['sampled', 1],
    ['not sampled', 0],
  ])('sends one check-in pair for a cron request that is %s', (_, tracesSampleRate) => {
    const captureCheckIn = setUpClient(tracesSampleRate);

    handleRequest();

    expect(captureCheckIn).toHaveBeenCalledTimes(2);
    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: CRON_PATH, status: 'in_progress' },
      MONITOR_CONFIG,
      expect.anything(),
    );
    expect(captureCheckIn).toHaveBeenNthCalledWith(
      2,
      { checkInId: CHECK_IN_ID, monitorSlug: CRON_PATH, status: 'ok', duration: expect.any(Number) },
      MONITOR_CONFIG,
      expect.anything(),
    );
  });

  it.each([
    ['sampled', 1],
    ['not sampled', 0],
  ])('sends an error check-in for a failed cron request that is %s', (_, tracesSampleRate) => {
    const captureCheckIn = setUpClient(tracesSampleRate);

    handleRequest({ statusCode: 500 });

    expect(captureCheckIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ checkInId: CHECK_IN_ID, status: 'error' }),
      MONITOR_CONFIG,
      expect.anything(),
    );
  });

  it.each([
    ['a cron path with a query string', '/api/cron/example?full=1', '/api/cron/example?full=1'],
    ['a request with a query string that the cron path does not have', CRON_PATH, '/api/cron/example?full=1'],
  ])('matches %s', (_, cronPath, path) => {
    const captureCheckIn = setUpClient(0, cronPath);

    handleRequest({ path });

    expect(captureCheckIn).toHaveBeenCalledTimes(2);
    expect(captureCheckIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ monitorSlug: cronPath, status: 'ok' }),
      MONITOR_CONFIG,
      expect.anything(),
    );
  });

  it('matches a cron path that a dynamic route handles', () => {
    const captureCheckIn = setUpClient(1);

    handleRequest({ route: '/api/cron/[job]' });

    expect(captureCheckIn).toHaveBeenCalledTimes(2);
    expect(captureCheckIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ monitorSlug: CRON_PATH, status: 'ok' }),
      MONITOR_CONFIG,
      expect.anything(),
    );
  });

  it('matches the route of a sampled request when its URL is not the cron path', () => {
    const captureCheckIn = setUpClient(1);

    handleRequest({ path: '/rewritten' });

    expect(captureCheckIn).toHaveBeenCalledTimes(2);
  });

  it('sends no check-in for a proxy run', () => {
    const captureCheckIn = setUpClient(0);

    handleRequest({ rootSpanType: 'Next.request' });

    expect(captureCheckIn).not.toHaveBeenCalled();
  });

  it.each([
    ['another user agent', { userAgent: 'curl/8.7.1' }],
    ['another path', { path: '/api/other', route: '/api/other' }],
  ])('sends no check-in for a request with %s', (_, request) => {
    const captureCheckIn = setUpClient(1);

    handleRequest(request);

    expect(captureCheckIn).not.toHaveBeenCalled();
  });

  it('leaves no check-in data on the root span', () => {
    setUpClient(1);

    const attributes = spanToJSON(handleRequest()).attributes;

    expect(Object.keys(attributes).filter(key => key.startsWith('sentry.cron'))).toEqual([]);
  });
});
