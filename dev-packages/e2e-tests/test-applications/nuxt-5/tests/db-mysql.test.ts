import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment } from '@sentry-internal/test-utils';
import { MYSQL_UNSUPPORTED, RUNTIME } from './runtime';

test.skip(RUNTIME === 'cloudflare', MYSQL_UNSUPPORTED);

// `mysql` publishes no diagnostics channels itself, so its spans only exist when Nitro bundles the
// driver and the orchestrion build-time transform injects the channels (#27271).
test('Instruments mysql automatically', async ({ baseURL }) => {
  const spansPromise = collectStreamedSpansUntilSegment(
    'nuxt-5',
    span => span.attributes['url.path']?.value === '/api/db-mysql',
  );

  const response = await fetch(`${baseURL}/api/db-mysql`);
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ status: 'ok' });

  const spans = await spansPromise;
  const rootSpan = spans.find(span => span.is_segment && span.attributes['url.path']?.value === '/api/db-mysql');

  expect(spans).toContainEqual(
    expect.objectContaining({
      trace_id: rootSpan?.trace_id,
      name: 'SELECT',
      status: 'ok',
      is_segment: false,
      attributes: expect.objectContaining({
        'sentry.op': { type: 'string', value: 'db' },
        'sentry.origin': { type: 'string', value: 'auto.db.mysql' },
        'db.system.name': { type: 'string', value: 'mysql' },
        'db.query.text': { type: 'string', value: 'SELECT ? + ? AS solution' },
      }),
    }),
  );
});
