import { expect, test } from '@playwright/test';
import { waitForError, waitForStreamedSpan } from '@sentry-internal/test-utils';

test('should not capture serverside suspense errors', async ({ page }) => {
  const pageServerComponentSpanPromise = waitForStreamedSpan('nextjs-15', span => {
    return span.name === 'GET /suspense-error' && span.is_segment;
  });

  let errorEvent;
  waitForError('nextjs-15', async errorEvent => {
    return !!errorEvent.exception?.values?.[0]?.value?.includes('Suspense Exception');
  }).then(event => {
    errorEvent = event;
  });

  await page.goto(`/suspense-error`);

  // The page flushes the SDK before it responds, so an error would arrive before the segment.
  const pageServerComponentSpan = await pageServerComponentSpanPromise;
  expect(pageServerComponentSpan).toBeDefined();

  expect(errorEvent).toBeUndefined();
});
