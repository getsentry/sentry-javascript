import { expect, test } from '@playwright/test';
import { waitForError, waitForTransaction } from '@sentry-internal/test-utils';

test('should not capture serverside suspense errors', async ({ page }) => {
  const pageServerComponentTransactionPromise = waitForTransaction('nextjs-16', async transactionEvent => {
    return transactionEvent?.transaction === 'GET /suspense-error';
  });

  let errorEvent;
  waitForError('nextjs-16', async errorEvent => {
    return !!errorEvent.exception?.values?.[0]?.value?.includes('Suspense Exception');
  }).then(event => {
    errorEvent = event;
  });

  await page.goto(`/suspense-error`);

  // The page flushes the SDK before it responds, so an error would arrive before the segment.
  const pageServerComponentTransaction = await pageServerComponentTransactionPromise;
  expect(pageServerComponentTransaction).toBeDefined();

  expect(errorEvent).toBeUndefined();
});
