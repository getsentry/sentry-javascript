import { expect } from '@playwright/test';
import { sentryTest } from '../../../../utils/fixtures';
import { envelopeRequestParser, shouldSkipTracingTest, waitForTransactionRequest } from '../../../../utils/helpers';

sentryTest('sends the URL of the page that a redirect leads to', async ({ getLocalTestUrl, page }) => {
  sentryTest.skip(shouldSkipTracingTest() || !!process.env.PW_BUNDLE?.startsWith('bundle'));

  const url = await getLocalTestUrl({ testDir: __dirname });
  await page.route(/\/(moved|new)$/, route => route.fulfill({ json: {} }));
  await page.goto(url);

  const transactionPromise = waitForTransactionRequest(page);
  await page.locator('#visit').click();

  const transaction = envelopeRequestParser(await transactionPromise);
  expect(transaction.transaction).toBe('/new');
  expect(transaction.request?.url).toMatch(/\/new$/);
});
