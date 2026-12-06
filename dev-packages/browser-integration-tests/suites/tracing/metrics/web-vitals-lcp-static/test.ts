import { PAGELOAD } from '@sentry/conventions/op';
import type { Route } from '@playwright/test';
import { expect } from '@playwright/test';
import type { Event } from '@sentry/core';
import { sentryTest } from '../../../../utils/fixtures';
import {
  envelopeRequestParser,
  shouldSkipTracingTest,
  waitForLcpCandidate,
  waitForTransactionRequest,
} from '../../../../utils/helpers';

sentryTest.skip(shouldSkipTracingTest(), 'Requires tracing');

sentryTest('captures LCP vitals with element details', async ({ browserName, getLocalTestUrl, page }) => {
  if (browserName !== 'chromium') {
    sentryTest.skip();
  }

  page.route('**', route => route.continue());
  page.route('**/my/image.png?*', async (route: Route) => {
    return route.fulfill({
      path: `${__dirname}/assets/sentry-logo-600x179.png`,
    });
  });

  const url = await getLocalTestUrl({ testDir: __dirname });
  const eventPromise = waitForTransactionRequest(page, event => event.contexts?.trace?.op === PAGELOAD);
  await page.goto(url);
  await waitForLcpCandidate(page, 'img');
  await page.click('body');
  const eventData = envelopeRequestParser<Event>(await eventPromise);

  expect(eventData.measurements).toBeDefined();
  expect(eventData.measurements?.lcp?.value).toBeDefined();

  expect(eventData.contexts?.trace?.data?.['lcp.element'].startsWith('body >')).toBe(true);
  expect(eventData.contexts?.trace?.data?.['lcp.size']).toBeGreaterThan(0);
  expect(eventData.contexts?.trace?.data?.['lcp.loadTime']).toBeGreaterThan(0);
  expect(eventData.contexts?.trace?.data?.['lcp.renderTime']).toBeGreaterThan(0);
  expect(eventData.contexts?.trace?.data?.['lcp.url']).toBe(
    'https://sentry-test-site.example/my/image.png?token=[Filtered]&v=1',
  );

  // The LCP value should be the renderTime because the renderTime is set
  expect(eventData.measurements?.lcp?.value).toBeCloseTo(eventData.contexts?.trace?.data?.['lcp.renderTime']);
});
