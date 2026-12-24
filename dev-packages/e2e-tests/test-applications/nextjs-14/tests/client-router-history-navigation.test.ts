import { expect, test } from '@playwright/test';
import { getSpanOp, waitForNextjsHydration, waitForStreamedSpan } from '@sentry-internal/test-utils';

test('Creates a navigation span for `router.back()`', async ({ page }) => {
  const navigationSpanPromise = waitForStreamedSpan('nextjs-14', span => {
    return span.name === `/navigation/:param/router-back` && getSpanOp(span) === 'navigation';
  });

  await page.goto('/navigation/1337/router-back');
  await waitForNextjsHydration(page);
  await page.getByText('Go back home').click();
  await page.waitForURL('**/navigation', { waitUntil: 'commit' });
  await expect(page.getByText('router.back()', { exact: true })).toBeVisible();
  await page.getByText('router.back()').click();

  const navigationSpan = await navigationSpanPromise;

  expect(navigationSpan.attributes['navigation.type']?.value).toBe('router.back');
});

test('Creates a navigation span for `router.forward()`', async ({ page }) => {
  const navigationSpanPromise = waitForStreamedSpan('nextjs-14', span => {
    return (
      span.name === `/navigation/:param/router-push` &&
      getSpanOp(span) === 'navigation' &&
      span.attributes['navigation.type']?.value === 'router.forward'
    );
  });

  await page.goto('/navigation');
  await waitForNextjsHydration(page);
  await page.getByText('router.push()').click();
  await page.waitForURL('**/navigation/42/router-push', { waitUntil: 'commit' });
  await expect(page.getByText('hello world', { exact: true })).toBeVisible();
  await page.goBack({ waitUntil: 'commit' });
  await page.waitForURL('**/navigation', { waitUntil: 'commit' });
  await expect(page.getByText('router.forward()', { exact: true })).toBeVisible();
  await page.getByText('router.forward()').click();

  expect(await navigationSpanPromise).toBeDefined();
});
