import { expect } from '@playwright/test';
import { SENTRY_IDLE_SPAN_FINISH_REASON } from '@sentry/conventions/attributes';
import { sentryTest } from '../../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../../utils/helpers';
import { getSpanOp, waitForStreamedSpan } from '../../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest());

sentryTest(
  'lets a request end on its own when a second click interrupts the interaction',
  async ({ getLocalTestUrl, page }) => {
    await page.route('http://sentry-test-site.example/api/data', async route => {
      await new Promise(resolve => setTimeout(resolve, 500));
      await route.fulfill({ body: 'ok' });
    });

    const url = await getLocalTestUrl({ testDir: __dirname });
    const pageloadPromise = waitForStreamedSpan(page, span => span.is_segment && getSpanOp(span) === 'pageload');
    await page.goto(url);
    await pageloadPromise;

    const interactionPromise = waitForStreamedSpan(
      page,
      span =>
        span.is_segment &&
        getSpanOp(span) === 'ui.action.click' &&
        span.attributes[SENTRY_IDLE_SPAN_FINISH_REASON]?.value === 'interactionInterrupted',
    );
    const requestPromise = waitForStreamedSpan(page, span => getSpanOp(span) === 'http.client');

    await page.locator('[data-test-id=load-button]').click();
    await page.waitForRequest('http://sentry-test-site.example/api/data');
    await page.locator('[data-test-id=other-button]').click();

    const interaction = await interactionPromise;
    const request = await requestPromise;

    expect(request.parent_span_id).toBe(interaction.span_id);
    expect(request.status).toBe('ok');
    expect(interaction.end_timestamp).toBeGreaterThanOrEqual(request.start_timestamp);
    expect(request.end_timestamp).toBeGreaterThan(interaction.end_timestamp);
  },
);
