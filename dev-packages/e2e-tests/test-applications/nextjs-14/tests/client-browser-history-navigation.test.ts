import { expect, type Page, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';

// While the idle span of a push is open, going back only renames it, and no `browser.popstate` span starts.
function waitForIdleSpanEnd(page: Page) {
  return page.waitForFunction(
    () => !(window as unknown as { __SENTRY_ACTIVE_SPAN__: () => boolean }).__SENTRY_ACTIVE_SPAN__(),
  );
}

test('Creates a navigation span for browser-back', async ({ page }) => {
  const navigationSpanPromise = waitForStreamedSpan('nextjs-14', span => {
    return (
      span.name === `/navigation/:param/browser-back` &&
      getSpanOp(span) === 'navigation' &&
      span.attributes['navigation.type']?.value === 'browser.popstate'
    );
  });

  await page.goto('/navigation/42/browser-back');
  await page.getByText('Go back home').click();
  await page.waitForURL('**/navigation', { waitUntil: 'commit' });
  await expect(page.getByText('router.push()', { exact: true })).toBeEnabled();
  await waitForIdleSpanEnd(page);
  await page.goBack({ waitUntil: 'commit' });

  expect(await navigationSpanPromise).toBeDefined();
});

test('Creates a navigation span for browser-forward', async ({ page }) => {
  const navigationSpanPromise = waitForStreamedSpan('nextjs-14', span => {
    return (
      span.name === `/navigation/:param/router-push` &&
      getSpanOp(span) === 'navigation' &&
      span.attributes['navigation.type']?.value === 'browser.popstate'
    );
  });

  await page.goto('/navigation');
  await page.getByText('router.push()').click();
  await page.waitForURL('**/navigation/42/router-push', { waitUntil: 'commit' });
  await expect(page.getByText('hello world', { exact: true })).toBeVisible();
  await waitForIdleSpanEnd(page);
  await page.goBack({ waitUntil: 'commit' });
  await page.waitForURL('**/navigation', { waitUntil: 'commit' });
  await expect(page.getByText('router.push()', { exact: true })).toBeEnabled();
  await waitForIdleSpanEnd(page);
  await page.goForward({ waitUntil: 'commit' });

  expect(await navigationSpanPromise).toBeDefined();
});
