import { expect, test } from '@playwright/test';
import { getSpanOp, waitForNextjsHydration, waitForStreamedSpan } from '@sentry-internal/test-utils';

test('Creates a navigation span for `router.push()`', async ({ page }) => {
  const navigationSpanPromise = waitForStreamedSpan('nextjs-14', span => {
    return (
      span.name === `/navigation/:param/router-push` &&
      span.attributes['url.path']?.value === '/navigation/push-test/router-push' &&
      getSpanOp(span) === 'navigation' &&
      span.attributes['navigation.type']?.value === 'router.push'
    );
  });

  await page.goto('/navigation?target=push-test');
  await waitForNextjsHydration(page);
  await page.getByText('router.push()').click();

  expect(await navigationSpanPromise).toBeDefined();
});

test('Creates a navigation span for `router.replace()`', async ({ page }) => {
  const navigationSpanPromise = waitForStreamedSpan('nextjs-14', span => {
    return (
      span.name === `/navigation/:param/router-replace` &&
      getSpanOp(span) === 'navigation' &&
      span.attributes['navigation.type']?.value === 'router.replace'
    );
  });

  await page.goto('/navigation');
  await waitForNextjsHydration(page);
  await page.getByText('router.replace()').click();

  expect(await navigationSpanPromise).toBeDefined();
});
