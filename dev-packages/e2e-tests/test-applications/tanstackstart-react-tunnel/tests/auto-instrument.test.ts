import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, isServerSpanAt, waitForError } from '@sentry-internal/test-utils';
import type { SerializedStreamedSpan } from '@sentry/core';

const APP_NAME = 'tanstackstart-react-tunnel';

// The app has no `src/server.ts`, and its `src/start.ts` registers no Sentry middleware.
test('instruments a page and its server function without manual setup', async ({ page }) => {
  const isFunctionSpan = (span: SerializedStreamedSpan): boolean =>
    span.attributes['sentry.origin']?.value === 'auto.function.tanstackstart.server';
  const spansPromise = collectStreamedSpansUntilSegment(APP_NAME, isServerSpanAt('/app/server-fn'), isFunctionSpan);

  await page.goto('/app/server-fn');

  const spans = await spansPromise;
  const serverSpan = spans.find(isServerSpanAt('/app/server-fn'))!;
  const functionSpans = spans.filter(isFunctionSpan);
  expect(functionSpans).toHaveLength(1);
  expect(functionSpans[0]).toMatchObject({ name: 'getGreeting', trace_id: serverSpan.trace_id });

  const traceMeta = page.locator('meta[name="sentry-trace"]');
  await expect(traceMeta).toHaveCount(1);
  expect((await traceMeta.getAttribute('content'))?.split('-')[0]).toBe(serverSpan.trace_id);
});

test('captures an API route error without manual setup', async ({ request }) => {
  const errorPromise = waitForError(
    APP_NAME,
    event => event.exception?.values?.[0]?.value === 'Auto-instrumentation test error',
  );

  await request.get('/app/api/uninstrumented-error');

  expect((await errorPromise).exception?.values?.[0]?.mechanism).toMatchObject({
    type: 'auto.middleware.tanstackstart.request',
    handled: false,
  });
});
