import { expect } from '@playwright/test';
import { SENTRY_IDLE_SPAN_FINISH_REASON } from '@sentry/conventions/attributes';
import { sentryTest } from '../../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../../utils/helpers';
import { getSpanOp, waitForStreamedSpan } from '../../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest());

sentryTest('ends a running request with the pageload span on pagehide', async ({ getLocalTestUrl, page }) => {
  await page.route('http://sentry-test-site.example/api/data', async route => {
    await new Promise(resolve => setTimeout(resolve, 2000));
    await route.fulfill({ body: 'ok' });
  });

  const url = await getLocalTestUrl({ testDir: __dirname });
  const pageloadPromise = waitForStreamedSpan(page, span => span.is_segment && getSpanOp(span) === 'pageload');
  const requestPromise = waitForStreamedSpan(page, span => getSpanOp(span) === 'http.client');

  await Promise.all([page.goto(url), page.waitForRequest('http://sentry-test-site.example/api/data')]);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

  const pageload = await pageloadPromise;
  const request = await requestPromise;

  expect(pageload.attributes[SENTRY_IDLE_SPAN_FINISH_REASON]?.value).toBe('documentHidden');
  expect(request.parent_span_id).toBe(pageload.span_id);
  expect(request.end_timestamp).toBe(pageload.end_timestamp);
});
