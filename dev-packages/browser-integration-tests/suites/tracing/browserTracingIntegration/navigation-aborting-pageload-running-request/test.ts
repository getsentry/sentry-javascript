import { expect } from '@playwright/test';
import { HTTP_RESPONSE_STATUS_CODE, SENTRY_IDLE_SPAN_FINISH_REASON } from '@sentry/conventions/attributes';
import { sentryTest } from '../../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../../utils/helpers';
import { getSpanOp, waitForStreamedSpan } from '../../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest());

sentryTest(
  'lets a long poll end on its own when a navigation cancels the pageload',
  async ({ getLocalTestUrl, page }) => {
    await page.route('http://sentry-test-site.example/api/notifications/poll', async route => {
      await new Promise(resolve => setTimeout(resolve, 1500));
      await route.fulfill({ body: '{"notifications":[]}' });
    });

    const url = await getLocalTestUrl({ testDir: __dirname });
    const pageloadPromise = waitForStreamedSpan(page, span => span.is_segment && getSpanOp(span) === 'pageload');
    const pollPromise = waitForStreamedSpan(page, span => getSpanOp(span) === 'http.client');

    await Promise.all([page.goto(url), page.waitForRequest('http://sentry-test-site.example/api/notifications/poll')]);
    await page.evaluate(() => window.history.pushState({}, '', '/dashboard'));

    const pageload = await pageloadPromise;
    const poll = await pollPromise;

    expect(pageload.attributes[SENTRY_IDLE_SPAN_FINISH_REASON]?.value).toBe('cancelled');
    expect(poll.parent_span_id).toBe(pageload.span_id);
    expect(pageload.end_timestamp).toBeGreaterThanOrEqual(poll.start_timestamp);
    expect(poll.end_timestamp).toBeGreaterThan(pageload.end_timestamp);
    expect(poll.status).toBe('ok');
    expect(poll.attributes[HTTP_RESPONSE_STATUS_CODE]?.value).toBe(200);
  },
);
