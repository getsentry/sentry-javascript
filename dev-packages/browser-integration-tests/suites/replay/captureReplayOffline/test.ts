import { expect } from '@playwright/test';
import { sentryTest } from '../../../utils/fixtures';
import { envelopeUrlRegex, waitForOfflineQueueLength } from '../../../utils/helpers';
import { getReplayEvent, shouldSkipReplayTest, waitForReplayRequest } from '../../../utils/replayHelpers';

sentryTest.skip(shouldSkipReplayTest());

sentryTest('should capture replays offline', async ({ getLocalTestUrl, page }) => {
  // makeBrowserOfflineTransport is not included in any CDN bundles
  if (process.env.PW_BUNDLE?.startsWith('bundle')) {
    sentryTest.skip();
  }

  const reqPromise0 = waitForReplayRequest(page, 0);
  const reqPromise1 = waitForReplayRequest(page, 1);

  const url = await getLocalTestUrl({ testDir: __dirname });

  // This would be the obvious way to test offline support but it doesn't appear to work!
  // await context.setOffline(true);

  // Abort the first envelope request so the event gets queued
  await page.route(/ingest\.sentry\.io/, route => route.abort('internetdisconnected'), { times: 1 });

  const failedRequestPromise = page.waitForEvent('requestfailed', req => envelopeUrlRegex.test(req.url()));

  await page.goto(url);

  // The replay is queued before the first attempt too, so wait until that attempt failed.
  await failedRequestPromise;
  await waitForOfflineQueueLength(page, 1);

  // Now send a second event which should be queued after the the first one and force flushing the queue
  await page.locator('button').click();

  const replayEvent0 = getReplayEvent(await reqPromise0);
  const replayEvent1 = getReplayEvent(await reqPromise1);

  // Check that we received the envelopes in the correct order
  expect(replayEvent0.timestamp).toBeGreaterThan(0);
  expect(replayEvent1.timestamp).toBeGreaterThan(0);
  expect(replayEvent0.timestamp).toBeLessThan(replayEvent1.timestamp || 0);
});
