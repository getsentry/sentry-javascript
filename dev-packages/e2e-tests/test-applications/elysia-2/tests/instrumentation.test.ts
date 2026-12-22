import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, getSpanOp, waitForError } from '@sentry-internal/test-utils';

[
  { path: '/health', route: '/health', body: 'ok' },
  { path: '/users/alex', route: '/users/:id', body: 'alex' },
  { path: '/teams/engineering/users/alex', route: '/teams/:team/users/:id', body: 'alex' },
].forEach(({ path, route, body }) => {
  test(`continues the incoming trace and names lifecycle spans for ${route}`, async ({ request }) => {
    const traceId = randomBytes(16).toString('hex');
    const parentSpanId = randomBytes(8).toString('hex');
    const spansPromise = collectStreamedSpansUntilSegment(
      'elysia-2',
      span => span.trace_id === traceId && span.name === `GET ${route}`,
    );

    const response = await request.get(path, { headers: { 'sentry-trace': `${traceId}-${parentSpanId}-1` } });
    expect(response.status()).toBe(200);
    expect(await response.text()).toBe(body);
    await request.get('/flush');

    const spans = await spansPromise;
    const roots = spans.filter(span => span.is_segment);
    expect(roots).toHaveLength(1);
    const root = roots[0]!;
    expect(root.name).toBe(`GET ${route}`);
    expect(root.status).toBe('ok');
    expect(getSpanOp(root)).toBe('http.server');
    expect(root.attributes['sentry.segment.name.source']?.value).toBe('route');
    expect(root.parent_span_id).toBe(parentSpanId);
    expect(root.attributes['http.route']?.value).toBe(route);
    expect(response.headers()['sentry-trace']).toBe(`${traceId}-${root.span_id}-1`);
    expect(response.headers().baggage).toContain(`sentry-trace_id=${traceId}`);
    expect(response.headers().baggage).toContain('sentry-environment=qa');

    const handlers = spans.filter(span => getSpanOp(span) === 'handler');
    expect(handlers).toHaveLength(2);
    const phase = handlers.find(span => span.parent_span_id === root.span_id)!;
    const handler = handlers.find(span => span.parent_span_id === phase.span_id)!;
    expect(handler.parent_span_id).toBe(phase.span_id);
    for (const span of handlers) {
      expect(span.name).toBe(route);
      expect(span.attributes['http.route']?.value).toBe(route);
      expect(span.attributes['sentry.origin']?.value).toBe('auto.http.elysia');
    }
  });
});

test('captures errors with request context and marks the request span as errored', async ({ request }) => {
  const id = randomBytes(8).toString('hex');
  const errorPromise = waitForError('elysia-2', event => {
    return event.exception?.values?.[0]?.value === `Failed to load user ${id}`;
  });
  const spansPromise = collectStreamedSpansUntilSegment(
    'elysia-2',
    span => span.name === 'GET /errors/:id' && span.attributes['url.path']?.value === `/errors/${id}`,
  );

  const response = await request.get(`/errors/${id}`);
  expect(response.status()).toBe(500);
  await request.get('/flush');

  const [event, spans] = await Promise.all([errorPromise, spansPromise]);
  const root = spans.find(span => span.is_segment)!;
  expect(root.status).toBe('error');
  expect(event.transaction).toBe('GET /errors/:id');
  expect(event.request?.url).toBe(response.url());
  expect(event.request?.method).toBe('GET');
  expect(event.request?.headers).toBeDefined();
  expect(event.sdk?.name).toBe('sentry.javascript.elysia');
  expect(event.contexts?.trace?.trace_id).toBe(root.trace_id);
  expect(event.exception?.values).toHaveLength(1);
  expect(event.exception?.values?.[0]?.mechanism).toEqual({ type: 'auto.http.elysia.on_error', handled: false });
});

test('creates one request root when an instrumented child app is mounted', async ({ request }) => {
  const traceId = randomBytes(16).toString('hex');
  const spansPromise = collectStreamedSpansUntilSegment(
    'elysia-2',
    span => span.trace_id === traceId && span.name === 'GET /child/health',
  );

  const response = await request.get('/child/health', {
    headers: { 'sentry-trace': `${traceId}-1234567890123456-1` },
  });
  expect(await response.text()).toBe('child');
  await request.get('/flush');

  const roots = (await spansPromise).filter(span => span.is_segment);
  expect(roots).toHaveLength(1);
  expect(roots[0]?.name).toBe('GET /child/health');
});

test('creates a request root when an onRequest hook returns before routing', async ({ request }) => {
  const traceId = randomBytes(16).toString('hex');
  const spansPromise = collectStreamedSpansUntilSegment('elysia-2', span => span.trace_id === traceId);

  const response = await request.get('/early', {
    headers: { 'sentry-trace': `${traceId}-1234567890123456-1` },
  });
  expect(response.status()).toBe(401);
  await request.get('/flush');

  const roots = (await spansPromise).filter(span => span.is_segment);
  expect(roots).toHaveLength(1);
  expect(roots[0]?.name).toBe('GET');
  expect(roots[0]?.attributes['http.route']).toBeUndefined();
});

test('isolates user and tag data between concurrent requests', async ({ request }) => {
  const users = ['alex', 'sam', 'jordan'];

  const responses = await Promise.all(users.map(id => request.get(`/isolation/${id}`)));
  const data = await Promise.all(responses.map(response => response.json()));

  expect(data).toEqual(users.map(id => ({ id, user: id, tag: id })));
});
