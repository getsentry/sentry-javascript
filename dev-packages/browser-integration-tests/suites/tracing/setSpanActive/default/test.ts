import { expect } from '@playwright/test';
import { sentryTest } from '../../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../../utils/helpers';
import { collectStreamedSpans, waitForStreamedSpan } from '../../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest(), 'Requires tracing');

sentryTest('sets an inactive span active and adds child spans to it', async ({ getLocalTestUrl, page }) => {
  const spans = collectStreamedSpans(page);
  const rootPromise = waitForStreamedSpan(page, span => span.name === 'checkout-flow' && span.is_segment);

  const url = await getLocalTestUrl({ testDir: __dirname });
  await page.goto(url);

  await rootPromise;
  await page.evaluate(() => (window as any).Sentry.flush());
  const checkoutSpan = spans.find(s => s.name === 'checkout-flow');
  const checkoutSpanId = checkoutSpan?.span_id;
  expect(checkoutSpanId).toMatch(/[a-f\d]{16}/);

  expect(spans.filter(s => !s.is_segment)).toHaveLength(3);

  const checkoutStep1 = spans.find(s => s.name === 'checkout-step-1');
  const checkoutStep11 = spans.find(s => s.name === 'checkout-step-1-1');
  const checkoutStep2 = spans.find(s => s.name === 'checkout-step-2');

  expect(checkoutStep1).toBeDefined();
  expect(checkoutStep11).toBeDefined();
  expect(checkoutStep2).toBeDefined();

  expect(checkoutStep1?.parent_span_id).toBe(checkoutSpanId);
  expect(checkoutStep2?.parent_span_id).toBe(checkoutSpanId);

  // despite 1-1 being called within 1, it's still parented to the root span
  // due to this being default behaviour in browser environments
  expect(checkoutStep11?.parent_span_id).toBe(checkoutSpanId);
});
