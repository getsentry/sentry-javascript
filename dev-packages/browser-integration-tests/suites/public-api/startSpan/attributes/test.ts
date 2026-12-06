import { expect } from '@playwright/test';
import { sentryTest } from '../../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../../utils/helpers';
import { waitForStreamedSpan } from '../../../../utils/spanUtils';

sentryTest.skip(shouldSkipTracingTest(), 'Requires tracing');

sentryTest('sends an empty string attribute', async ({ getLocalTestUrl, page }) => {
  const url = await getLocalTestUrl({ testDir: __dirname });
  const spanPromise = waitForStreamedSpan(page, span => span.name === 'child_span');
  await page.goto(url);

  const span = await spanPromise;
  expect(span.attributes.someAttribute).toEqual({ type: 'string', value: '' });
});
