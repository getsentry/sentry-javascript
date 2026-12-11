import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan, type SerializedStreamedSpan } from '@sentry-internal/test-utils';

const APP = 'react-router-7-auto-instrument';

function isRootSpan(span: SerializedStreamedSpan, op: string, path: string): boolean {
  return getSpanOp(span) === op && !!span.is_segment && span.attributes['url.path']?.value === path;
}

/** Collects the navigation root spans up to the one to `untilPath`. */
function collectNavigationSpans(untilPath: string): Promise<SerializedStreamedSpan[]> {
  const spans: SerializedStreamedSpan[] = [];
  return waitForStreamedSpan(APP, span => {
    if (getSpanOp(span) !== 'navigation' || !span.is_segment) return false;
    spans.push(span);
    return span.attributes['url.path']?.value === untilPath;
  }).then(() => spans);
}

test('names the page load span by the route', async ({ page }) => {
  const spanPromise = waitForStreamedSpan(APP, span => isRootSpan(span, 'pageload', '/users/5'));

  await page.goto('/users/5');

  const span = await spanPromise;
  expect(span.name).toBe('/users/:id');
  expect(span.attributes).toMatchObject({
    'sentry.op': { value: 'pageload' },
    'sentry.origin': { value: 'auto.pageload.browser' },
    'sentry.segment.name.source': { value: 'route' },
    'url.template': { value: '/users/:id' },
  });
});

test('gives one navigation span named by the route for a click', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('id=navigation')).toBeVisible();

  const spansPromise = collectNavigationSpans('/');
  await page.locator('id=navigation').click();
  await expect(page.locator('id=user')).toBeVisible();
  await page.locator('id=home').click();

  const spans = (await spansPromise).filter(span => span.attributes['url.path']?.value === '/users/5');
  expect(spans).toHaveLength(1);
  expect(spans[0]?.name).toBe('/users/:id');
  expect(spans[0]?.attributes).toMatchObject({
    'sentry.op': { value: 'navigation' },
    'sentry.origin': { value: 'auto.navigation.browser' },
    'sentry.segment.name.source': { value: 'route' },
    'url.template': { value: '/users/:id' },
  });
});

test('gives one navigation span named by the route for a back navigation', async ({ page }) => {
  await page.goto('/users/5');
  await page.locator('id=navigation-next').click();
  await expect(page).toHaveURL(/\/users\/6$/);
  // Browser tracing takes a navigation without a click within 1.5 seconds
  // of the last one for a redirect.
  await page.waitForTimeout(2000);

  // The pageload span is for `/users/5` too, so only navigations count.
  const spansPromise = collectNavigationSpans('/');
  await page.goBack();
  await expect(page).toHaveURL(/\/users\/5$/);
  await page.locator('id=home').click();

  const spans = (await spansPromise).filter(span => span.attributes['url.path']?.value === '/users/5');
  expect(spans).toHaveLength(1);
  expect(spans[0]?.name).toBe('/users/:id');
  expect(spans[0]?.attributes).toMatchObject({
    'sentry.op': { value: 'navigation' },
    'sentry.origin': { value: 'auto.navigation.browser' },
    'sentry.segment.name.source': { value: 'route' },
    'url.template': { value: '/users/:id' },
  });
});
