import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, getSpanOp } from '@sentry-internal/test-utils';

test('keeps manually started spans in the request trace with their parent-child relationship', async ({ request }) => {
  const spansPromise = collectStreamedSpansUntilSegment('elysia-2', 'GET /manual-spans');

  await request.get('/manual-spans');
  await request.get('/flush');

  const spans = await spansPromise;
  const root = spans.find(span => span.is_segment)!;
  const manual = spans.filter(span => span.attributes['sentry.origin']?.value === 'manual');
  expect(manual).toHaveLength(2);
  const parent = manual.find(span => span.name === 'load-profile')!;
  const child = manual.find(span => span.name === 'decode-profile')!;
  expect(parent.trace_id).toBe(root.trace_id);
  expect(parent.parent_span_id).toBe(root.span_id);
  expect(child.parent_span_id).toBe(parent.span_id);
});

test('names route-specific middleware and its handler spans', async ({ request }) => {
  const spansPromise = collectStreamedSpansUntilSegment('elysia-2', 'GET /with-middleware/test');

  const response = await request.get('/with-middleware/test');
  expect(await response.json()).toEqual({ middleware: true });
  await request.get('/flush');

  const spans = await spansPromise;
  expect(spans.filter(span => span.name === '<unknown>')).toHaveLength(0);
  const phases = spans.filter(span => span.name === 'BeforeHandle');
  expect(phases).toHaveLength(1);
  expect(getSpanOp(phases[0]!)).toBe('middleware');
  expect(phases[0]?.attributes['sentry.origin']?.value).toBe('auto.http.elysia');
  const middleware = spans.filter(
    span => getSpanOp(span) === 'middleware' && span.parent_span_id === phases[0]?.span_id,
  );
  expect(middleware).toHaveLength(1);
  expect(middleware[0]?.name).toBe('anonymous');
  const handlers = spans.filter(span => getSpanOp(span) === 'handler');
  expect(handlers.map(span => span.name)).toEqual(['/with-middleware/test', '/with-middleware/test']);
});

test('preserves the POST body and request metadata', async ({ request }) => {
  const spansPromise = collectStreamedSpansUntilSegment('elysia-2', 'POST /post');
  const body = { name: 'Alex', team: 'engineering' };

  const response = await request.post('/post', { data: body });
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok', body });
  await request.get('/flush');

  const root = (await spansPromise).find(span => span.is_segment)!;
  expect(root.name).toBe('POST /post');
  expect(root.attributes['url.path']?.value).toBe('/post');
  expect(root.attributes['url.full']?.value).toBe(response.url());
});
