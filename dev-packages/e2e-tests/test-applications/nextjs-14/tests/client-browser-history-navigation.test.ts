import { expect, type Page, test } from '@playwright/test';
import { getSpanOp, waitForNextjsHydration, waitForStreamedSpan } from '@sentry-internal/test-utils';

// Going back or forward while the span of the previous navigation is open only renames that span, so the tests wait
// until the page has sent it.
function waitForNavigationSpanSent(page: Page, navigationType: string) {
  return page.waitForRequest(request => !!request.postData()?.includes(`"${navigationType}"`));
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
  await waitForNextjsHydration(page);
  const pushSpanSentPromise = waitForNavigationSpanSent(page, 'router.push');
  await page.getByText('Go back home').click();
  await page.waitForURL('**/navigation', { waitUntil: 'commit' });
  await expect(page.getByText('router.push()', { exact: true })).toBeVisible();
  await pushSpanSentPromise;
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
  await waitForNextjsHydration(page);
  const pushSpanSentPromise = waitForNavigationSpanSent(page, 'router.push');
  await page.getByText('router.push()').click();
  await page.waitForURL('**/navigation/42/router-push', { waitUntil: 'commit' });
  await expect(page.getByText('hello world', { exact: true })).toBeVisible();
  await pushSpanSentPromise;
  const backSpanSentPromise = waitForNavigationSpanSent(page, 'browser.popstate');
  await page.goBack({ waitUntil: 'commit' });
  await page.waitForURL('**/navigation', { waitUntil: 'commit' });
  await expect(page.getByText('router.push()', { exact: true })).toBeVisible();
  await backSpanSentPromise;
  await page.goForward({ waitUntil: 'commit' });

  expect(await navigationSpanPromise).toBeDefined();
});
