import { expect, test } from '@playwright/test';
import { collectStreamedSpans, collectStreamedSpansUntilSegment, getRuntime } from '@sentry-internal/test-utils';
import { isVinext } from './isVinext';

// pg is externalized, so the runtime module hook instruments it.
test('Instruments pg calls made during server-side rendering of a page', async ({ page }) => {
  test.skip(getRuntime() === 'bun' || getRuntime() === 'cloudflare', 'Bun and Workers have no runtime module hook');

  const traceId = crypto.randomUUID().replaceAll('-', '');
  await page.setExtraHTTPHeaders({ 'sentry-trace': `${traceId}-${traceId.slice(0, 16)}-1` });

  const spansPromise = collectStreamedSpansUntilSegment(
    'nextjs-16',
    span => span.is_segment && span.name === 'GET /db-page' && span.trace_id === traceId,
    span => span.name === 'SELECT',
  );

  await page.goto('/db-page');
  await expect(page.locator('#answer')).toHaveText('answer: 42');

  const spans = await spansPromise;

  expect(spans).toContainEqual(
    expect.objectContaining({
      name: 'SELECT',
      status: 'ok',
      attributes: expect.objectContaining({
        'sentry.op': { value: 'db', type: 'string' },
        'sentry.origin': { value: 'auto.db.postgres', type: 'string' },
        'db.system.name': { value: 'postgresql', type: 'string' },
        'db.query.text': { value: 'SELECT ? + ? AS answer', type: 'string' },
      }),
    }),
  );
});

// ioredis is bundle-safe and allowlisted, so the build-time loader instruments it.
test('Instruments ioredis calls made during server-side rendering of a page', async ({ page }) => {
  test.skip(isVinext, 'vinext does not run the build-time loader of webpack or Turbopack');

  const traceId = crypto.randomUUID().replaceAll('-', '');
  await page.setExtraHTTPHeaders({ 'sentry-trace': `${traceId}-${traceId.slice(0, 16)}-1` });

  const spansPromise = collectStreamedSpans(
    'nextjs-16',
    spans =>
      spans.some(span => span.is_segment && span.name === 'GET /db-page' && span.trace_id === traceId) &&
      spans.some(span => span.name === 'set localhost:6379') &&
      spans.some(span => span.name === 'get localhost:6379'),
  );

  await page.goto('/db-page');
  await expect(page.locator('#cached')).toHaveText('cached: 42');

  const spans = await spansPromise;

  expect(spans).toContainEqual(
    expect.objectContaining({
      name: 'set localhost:6379',
      status: 'ok',
      attributes: expect.objectContaining({
        'sentry.op': { value: 'db.query', type: 'string' },
        'sentry.origin': { value: 'auto.db.redis', type: 'string' },
        'db.system.name': { value: 'redis', type: 'string' },
        'db.operation.name': { value: 'set', type: 'string' },
        'db.query.text': { value: 'set page-key [1 other arguments]', type: 'string' },
      }),
    }),
  );
  expect(spans).toContainEqual(
    expect.objectContaining({
      name: 'get localhost:6379',
      status: 'ok',
      attributes: expect.objectContaining({
        'sentry.op': { value: 'db.query', type: 'string' },
        'sentry.origin': { value: 'auto.db.redis', type: 'string' },
        'db.system.name': { value: 'redis', type: 'string' },
        'db.operation.name': { value: 'get', type: 'string' },
        'db.query.text': { value: 'get page-key', type: 'string' },
      }),
    }),
  );
});
