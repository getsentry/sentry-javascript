import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan, type SerializedStreamedSpan } from '@sentry-internal/test-utils';

const APP = 'react-router-6-auto-instrument-routes';

const ROUTES = [
  { path: '/users/5', route: '/users/:id', link: 'to-user', content: 'user' },
  { path: '/projects/1/views/2', route: '/projects/:projectId/views/:viewId', link: 'to-view', content: 'view' },
  { path: '/settings/tabs/general', route: '/settings/tabs/:tab', link: 'to-tab', content: 'tab' },
];

/** Collects the navigation root spans up to the one to `untilPath`. */
function collectNavigationSpans(untilPath: string): Promise<SerializedStreamedSpan[]> {
  const spans: SerializedStreamedSpan[] = [];
  return waitForStreamedSpan(APP, span => {
    if (getSpanOp(span) !== 'navigation' || !span.is_segment) return false;
    spans.push(span);
    return span.attributes['url.path']?.value === untilPath;
  }).then(() => spans);
}

function expectOneNavigationSpan(spans: SerializedStreamedSpan[], path: string, route: string): void {
  const matching = spans.filter(span => span.attributes['url.path']?.value === path);
  expect(matching).toHaveLength(1);
  expect(matching[0]?.name).toBe(route);
  expect(matching[0]?.attributes).toMatchObject({
    'sentry.op': { value: 'navigation' },
    'sentry.origin': { value: 'auto.navigation.browser' },
    'sentry.segment.name.source': { value: 'route' },
    'url.template': { value: route },
  });
}

for (const { path, route, link, content } of ROUTES) {
  test(`names the page load span of ${path} by the route`, async ({ page }) => {
    const spanPromise = waitForStreamedSpan(
      APP,
      span => getSpanOp(span) === 'pageload' && !!span.is_segment && span.attributes['url.path']?.value === path,
    );

    await page.goto(path);

    const span = await spanPromise;
    expect(span.name).toBe(route);
    expect(span.attributes).toMatchObject({
      'sentry.op': { value: 'pageload' },
      'sentry.origin': { value: 'auto.pageload.browser' },
      'sentry.segment.name.source': { value: 'route' },
      'url.template': { value: route },
    });
  });

  test(`gives one navigation span named by the route for a click to ${path}`, async ({ page }) => {
    await page.goto('/');
    await expect(page.locator(`id=${link}`)).toBeVisible();

    const spansPromise = collectNavigationSpans('/');
    await page.locator(`id=${link}`).click();
    await expect(page.locator(`id=${content}`)).toBeVisible();
    await page.locator('id=home').click();

    expectOneNavigationSpan(await spansPromise, path, route);
  });

  test(`gives one navigation span named by the route for a back navigation to ${path}`, async ({ page }) => {
    await page.goto(path);
    await page.locator('id=home').click();
    await expect(page.locator(`id=${link}`)).toBeVisible();
    // Browser tracing takes a navigation without a click within 1.5 seconds
    // of the last one for a redirect.
    await page.waitForTimeout(2000);

    const spansPromise = collectNavigationSpans('/');
    await page.goBack();
    await expect(page.locator(`id=${content}`)).toBeVisible();
    await page.locator('id=home').click();

    expectOneNavigationSpan(await spansPromise, path, route);
  });
}
