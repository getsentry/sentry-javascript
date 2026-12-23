import { expect } from '@playwright/test';
import type { ClientReport } from '@sentry/core';
import { sentryTest } from '../../../../utils/fixtures';
import {
  envelopeRequestParser,
  hidePage,
  shouldSkipTracingTest,
  waitForClientReportRequest,
} from '../../../../utils/helpers';
import { observeStreamedSpan, waitForStreamedSpan } from '../../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest());

sentryTest('ignoreSpans matches scope attributes at span start', async ({ getLocalTestUrl, page }) => {
  const url = await getLocalTestUrl({ testDir: __dirname });

  const ignoredSpanNames = [
    'after-hidden',
    'child-of-ignored',
    'undefined-span-attribute',
    'scope-attribute-with-unit',
  ];

  observeStreamedSpan(page, span => {
    if (ignoredSpanNames.includes(span.name)) {
      throw new Error('Ignored span found');
    }
    return false;
  });

  const spanBeforePromise = waitForStreamedSpan(page, span => span.name === 'before-hidden');
  const spanAttributeWinsPromise = waitForStreamedSpan(page, span => span.name === 'span-attribute-wins');
  const clientReportPromise = waitForClientReportRequest(page);

  await page.goto(url);

  await Promise.all([spanBeforePromise, spanAttributeWinsPromise]);

  await hidePage(page);

  const clientReport = envelopeRequestParser<ClientReport>(await clientReportPromise);
  expect(clientReport.discarded_events).toEqual([{ category: 'span', quantity: 4, reason: 'ignored' }]);
});
