import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment } from '@sentry-internal/test-utils';

const APP_NAME = 'nestjs-11';

test('Creates spans for a guard, pipe, interceptor and middleware without @Injectable()', async ({ baseURL }) => {
  const spansPromise = collectStreamedSpansUntilSegment(APP_NAME, 'GET /test-undecorated-components/:id');

  const response = await fetch(`${baseURL}/test-undecorated-components/1`);
  expect(response.status).toBe(200);

  const spans = await spansPromise;

  const origins = Object.fromEntries(spans.map(span => [span.name, span.attributes?.['sentry.origin']?.value]));
  expect(origins).toMatchObject({
    UndecoratedGlobalGuard: 'auto.middleware.nestjs.guard',
    UndecoratedGuard: 'auto.middleware.nestjs.guard',
    UndecoratedPipe: 'auto.middleware.nestjs.pipe',
    UndecoratedInterceptor: 'auto.middleware.nestjs.interceptor',
    UndecoratedMiddleware: 'auto.middleware.nestjs',
  });
});

test('Creates a span for an exception filter without @Catch()', async ({ baseURL }) => {
  const spansPromise = collectStreamedSpansUntilSegment(APP_NAME, 'GET /test-undecorated-filter');

  const response = await fetch(`${baseURL}/test-undecorated-filter`);
  expect(response.status).toBe(400);

  const spans = await spansPromise;

  const filterSpan = spans.find(span => span.name === 'UndecoratedFilter');
  expect(filterSpan?.attributes?.['sentry.origin']?.value).toBe('auto.middleware.nestjs.exception_filter');
});
