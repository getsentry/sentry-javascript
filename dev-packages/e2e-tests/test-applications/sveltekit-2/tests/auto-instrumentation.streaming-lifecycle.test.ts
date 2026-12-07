import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, getSpanOp, waitForError } from '@sentry-internal/test-utils';

// The hooks files and most `+server` files of this app are not wrapped by hand.
test.describe('build-time auto-instrumentation', () => {
  test('wraps a `+server` handler', async ({ baseURL }) => {
    const traceId = randomUUID().replaceAll('-', '');
    const spansPromise = collectStreamedSpansUntilSegment(
      'sveltekit-2',
      span => span.trace_id === traceId && span.name === 'GET /api/users',
    );

    await fetch(`${baseURL}/api/users`, { headers: { 'sentry-trace': `${traceId}-1234567890123456-1` } });

    const spans = await spansPromise;
    const segment = spans.find(span => span.is_segment)!;
    expect(getSpanOp(segment)).toBe('http.server');

    const handlerSpans = spans.filter(span => getSpanOp(span) === 'function');
    expect(handlerSpans).toHaveLength(1);
    expect(handlerSpans[0]).toMatchObject({
      name: 'GET',
      parent_span_id: expect.any(String),
      attributes: expect.objectContaining({
        'sentry.origin': { value: 'auto.function.sveltekit', type: 'string' },
        'http.route': { value: '/api/users', type: 'string' },
      }),
    });
  });

  test('does not wrap a `+server` handler that is wrapped by hand a second time', async ({ baseURL }) => {
    const traceId = randomUUID().replaceAll('-', '');
    const spansPromise = collectStreamedSpansUntilSegment(
      'sveltekit-2',
      span => span.trace_id === traceId && span.name === 'GET /wrap-server-route/api',
    );

    await fetch(`${baseURL}/wrap-server-route/api`, { headers: { 'sentry-trace': `${traceId}-1234567890123456-1` } });

    const spans = await spansPromise;
    expect(spans.filter(span => getSpanOp(span) === 'function')).toHaveLength(1);
  });

  test('captures a `+server` handler error through the route wrapper', async ({ page }) => {
    const errorEventPromise = waitForError('sveltekit-2', errorEvent => {
      return errorEvent?.exception?.values?.[0]?.value === 'Server Route Error';
    });

    await page.goto('/server-route-error');

    expect((await errorEventPromise).exception?.values?.[0]?.mechanism).toMatchObject({
      type: 'auto.function.sveltekit.server_route',
      handled: false,
    });
  });

  test('captures a server render error through `handleError`', async ({ page }) => {
    const errorEventPromise = waitForError('sveltekit-2', errorEvent => {
      return errorEvent?.exception?.values?.[0]?.value === 'Server Render Error';
    });

    await page.goto('/server-render-error');

    const errorEvent = await errorEventPromise;
    expect(errorEvent.exception?.values?.[0]?.mechanism).toMatchObject({
      type: 'auto.function.sveltekit.handle_error',
      handled: true,
    });
    expect(errorEvent.transaction).toBe('GET /server-render-error');
  });
});
