import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { HTTP_RESPONSE_STATUS_CODE, SENTRY_IDLE_SPAN_FINISH_REASON, URL_PATH } from '@sentry/conventions/attributes';
import type { SerializedStreamedSpan } from '@sentry/core';
import { sentryTest } from '../../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../../utils/helpers';
import { getSpanOp, waitForStreamedSpan } from '../../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest());

const IDLE_TIMEOUT_SECONDS = 1;
const PRODUCTS_URL = 'http://sentry-test-site.example/api/products?category=shoes';

// Navigates to /products, which loads the product list with an XHR that fails after 0.5s. Before it does, the user
// navigates on to /products/42.
async function navigateAwayFromRunningRequest(
  page: Page,
  url: string,
): Promise<{ first: SerializedStreamedSpan; second: SerializedStreamedSpan; request: SerializedStreamedSpan }> {
  await page.route(
    url => url.href === PRODUCTS_URL,
    async route => {
      await new Promise(resolve => setTimeout(resolve, 500));
      await route.fulfill({ status: 404, body: '{"error":"unknown category"}' });
    },
  );

  const pageloadPromise = waitForStreamedSpan(page, span => span.is_segment && getSpanOp(span) === 'pageload');
  await page.goto(url);
  await pageloadPromise;

  const navigationPromise = (path: string): Promise<SerializedStreamedSpan> =>
    waitForStreamedSpan(
      page,
      span => span.is_segment && getSpanOp(span) === 'navigation' && span.attributes[URL_PATH]?.value === path,
    );
  const firstPromise = navigationPromise('/products');
  const secondPromise = navigationPromise('/products/42');
  const requestPromise = waitForStreamedSpan(page, span => getSpanOp(span) === 'http.client');

  await Promise.all([
    page.waitForRequest(request => request.url() === PRODUCTS_URL),
    page.evaluate(url => {
      window.history.pushState({}, '', '/products');
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url);
      xhr.send();
    }, PRODUCTS_URL),
  ]);
  await page.evaluate(() => window.history.pushState({}, '', '/products/42'));

  const [first, second, request] = await Promise.all([firstPromise, secondPromise, requestPromise]);
  return { first, second, request };
}

sentryTest(
  'lets an XHR end on its own with its error status when a second navigation cancels the first',
  async ({ getLocalTestUrl, page }) => {
    const url = await getLocalTestUrl({ testDir: __dirname });

    const { first, request } = await navigateAwayFromRunningRequest(page, url);

    expect(first.attributes[SENTRY_IDLE_SPAN_FINISH_REASON]?.value).toBe('cancelled');
    expect(request.parent_span_id).toBe(first.span_id);
    expect(first.end_timestamp).toBeGreaterThanOrEqual(request.start_timestamp);
    expect(request.end_timestamp).toBeGreaterThan(first.end_timestamp);
    expect(request.status).toBe('error');
    expect(request.attributes[HTTP_RESPONSE_STATUS_CODE]?.value).toBe(404);
  },
);

sentryTest(
  'does not restart the idle timeout of the second navigation when the XHR of the first one ends',
  async ({ getLocalTestUrl, page }) => {
    const url = await getLocalTestUrl({ testDir: __dirname });

    const { second, request } = await navigateAwayFromRunningRequest(page, url);

    expect(second.attributes[SENTRY_IDLE_SPAN_FINISH_REASON]?.value).toBe('idleTimeout');
    expect(request.end_timestamp).toBeLessThan(second.end_timestamp);
    expect(second.end_timestamp).toBeLessThan(request.end_timestamp + IDLE_TIMEOUT_SECONDS);
  },
);
