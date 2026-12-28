import { expect } from '@playwright/test';
import { sentryTest } from '../../../../utils/fixtures';
import { startCountingEnvelopes } from '../../../../utils/helpers';

sentryTest('drops error events when sampleRate is the string "0"', async ({ getLocalTestUrl, page }) => {
  const url = await getLocalTestUrl({ testDir: __dirname });
  const getErrorCount = startCountingEnvelopes(page, 'event');

  await page.goto(url);
  await page.waitForFunction('window._testDone');
  await page.evaluate('window.Sentry.getClient().flush()');

  expect(getErrorCount()).toBe(0);
});
