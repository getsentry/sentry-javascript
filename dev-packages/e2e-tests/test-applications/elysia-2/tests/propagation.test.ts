import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment } from '@sentry-internal/test-utils';

test('propagates the trace and baggage to an outgoing request', async ({ request }) => {
  const id = randomUUID();
  const outboundPromise = collectStreamedSpansUntilSegment(
    'elysia-2',
    span => span.name === 'GET /outgoing-fetch/:id' && span.attributes['url.path']?.value === `/outgoing-fetch/${id}`,
  );
  const inboundPromise = collectStreamedSpansUntilSegment(
    'elysia-2',
    span => span.name === 'GET /inbound-headers/:id' && span.attributes['url.path']?.value === `/inbound-headers/${id}`,
  );

  const response = await request.get(`/outgoing-fetch/${id}`);
  const data = await response.json();
  await request.get('/flush');

  const [outboundSpans, inboundSpans] = await Promise.all([outboundPromise, inboundPromise]);
  const outbound = outboundSpans.find(span => span.is_segment && span.name === 'GET /outgoing-fetch/:id')!;
  const inbound = inboundSpans.find(span => span.is_segment && span.name === 'GET /inbound-headers/:id')!;
  expect(inbound.trace_id).toBe(outbound.trace_id);
  expect(data.id).toBe(id);
  expect(data.headers['sentry-trace']).toMatch(new RegExp(`^${outbound.trace_id}-[a-f0-9]{16}-1$`));
  expect(data.headers.baggage).toContain(`sentry-trace_id=${outbound.trace_id}`);
  expect(data.headers.baggage).toContain('sentry-environment=qa');
  expect(data.headers.baggage).toMatch(/sentry-public_key=/);
});

test('propagates trace headers to an allowed external URL', async ({ request }) => {
  const spansPromise = collectStreamedSpansUntilSegment('elysia-2', 'GET /outgoing-external-allowed');

  const response = await request.get('/outgoing-external-allowed');
  const data = await response.json();
  await request.get('/flush');

  const root = (await spansPromise).find(span => span.is_segment && span.name === 'GET /outgoing-external-allowed')!;
  expect(data.headers['sentry-trace']).toMatch(new RegExp(`^${root.trace_id}-[a-f0-9]{16}-1$`));
  expect(data.headers.baggage).toContain(`sentry-trace_id=${root.trace_id}`);
  expect(data.headers.baggage).toContain('sentry-environment=qa');
});

test('omits trace headers for a disallowed external URL', async ({ request }) => {
  const spansPromise = collectStreamedSpansUntilSegment('elysia-2', 'GET /outgoing-external-disallowed');

  const response = await request.get('/outgoing-external-disallowed');
  const data = await response.json();
  await request.get('/flush');

  await spansPromise;
  expect(data.headers['sentry-trace']).toBeUndefined();
  expect(data.headers.baggage).toBeUndefined();
});
