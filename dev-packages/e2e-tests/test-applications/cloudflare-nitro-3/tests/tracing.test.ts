import { expect, test } from '@playwright/test';
import { collectStreamedSpans, getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';
import { SENTRY_ORIGIN, SENTRY_SEGMENT_NAME_SOURCE, URL_PATH } from '@sentry/conventions/attributes';
import { CACHE_GET, CACHE_PUT, DB_QUERY, HANDLER, HTTP_SERVER } from '@sentry/conventions/op';

const APP_NAME = 'cloudflare-nitro-3';

/** The spans of one request can arrive in more than one envelope, so this waits for the segment and `ops`. */
function collectRequestSpans(path: string, ops: string[]): Promise<SerializedStreamedSpan[]> {
  return collectStreamedSpans(
    APP_NAME,
    spans =>
      spans.some(span => span.is_segment && span.attributes[URL_PATH]?.value === path) &&
      ops.every(op => spans.some(span => getSpanOp(span) === op)),
  );
}

test('sends one `http.server` segment span per request, named after the route', async ({ request }) => {
  const spansPromise = collectRequestSpans('/api/users/42', [HANDLER]);

  const response = await request.get('/api/users/42');
  expect(await response.json()).toEqual({ id: '42' });

  const spans = await spansPromise;
  const serverSpans = spans.filter(span => getSpanOp(span) === HTTP_SERVER);
  expect(serverSpans).toHaveLength(1);
  expect(serverSpans[0]!.is_segment).toBe(true);
  expect(serverSpans[0]!.name).toBe('GET /api/users/:id');
  expect(serverSpans[0]!.attributes[SENTRY_ORIGIN]?.value).toBe('auto.http.cloudflare');
  expect(serverSpans[0]!.attributes[SENTRY_SEGMENT_NAME_SOURCE]?.value).toBe('route');

  const handlerSpan = spans.find(span => getSpanOp(span) === HANDLER)!;
  expect(handlerSpan.name).toBe('GET /api/users/:id');
  expect(handlerSpan.attributes[SENTRY_ORIGIN]?.value).toBe('auto.http.nitro.h3');
  expect(handlerSpan.parent_span_id).toBe(serverSpans[0]!.span_id);
});

test('creates cache spans for a cached function', async ({ request }) => {
  const spansPromise = collectRequestSpans('/api/cache', [CACHE_GET, CACHE_PUT]);

  await request.get(`/api/cache?user=user-${Date.now()}`);

  const spans = await spansPromise;
  const cacheSpans = spans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.cache.nitro');
  expect(cacheSpans.map(getSpanOp)).toEqual([CACHE_GET, CACHE_PUT, CACHE_GET]);
});

test('creates one span for a D1 query of `useDatabase`', async ({ request }) => {
  const spansPromise = collectRequestSpans('/api/database', [DB_QUERY]);

  const response = await request.get('/api/database');
  expect(await response.json()).toEqual({ value: 1 });

  const dbSpans = (await spansPromise).filter(span => getSpanOp(span) === DB_QUERY);
  expect(dbSpans.map(span => span.attributes[SENTRY_ORIGIN]?.value)).toEqual(['auto.db.cloudflare.d1']);
});

test('continues the trace in the Durable Object of Nitro', async ({ request }) => {
  const workerSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span => span.is_segment === true && span.attributes[URL_PATH]?.value === '/api/durable-object',
  );
  const durableObjectSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span => span.is_segment === true && span.attributes[URL_PATH]?.value === '/api/users/durable',
  );

  const response = await request.get('/api/durable-object');
  expect(await response.json()).toEqual({ id: 'durable' });

  const [workerSpan, durableObjectSpan] = await Promise.all([workerSpanPromise, durableObjectSpanPromise]);
  expect(durableObjectSpan.trace_id).toBe(workerSpan.trace_id);
});
