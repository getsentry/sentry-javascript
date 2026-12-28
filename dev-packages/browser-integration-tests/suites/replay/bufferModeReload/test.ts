import { expect } from '@playwright/test';
import { sentryTest } from '../../../utils/fixtures';
import {
  getReplaySnapshot,
  shouldSkipReplayTest,
  waitForReplayRequest,
  waitForReplayRunning,
} from '../../../utils/replayHelpers';

sentryTest.skip(shouldSkipReplayTest());

sentryTest('continues buffer session in session mode after error & reload', async ({ getLocalTestUrl, page }) => {
  const reqPromise1 = waitForReplayRequest(page, 0);

  const url = await getLocalTestUrl({ testDir: __dirname });

  await page.goto(url);

  // buffer session captures an error & switches to session mode
  await page.locator('#buttonError').click();
  await reqPromise1;

  // `waitForReplayRunning` is already true while buffering, so wait for the switch, which happens after the buffer is sent
  await expect.poll(async () => (await getReplaySnapshot(page)).recordingMode).toBe('session');
  const replay1 = await getReplaySnapshot(page);

  expect(replay1.session?.sampled).toEqual('buffer');
  expect(replay1.session?.segmentId).toBeGreaterThan(0);

  // Reload to ensure the session is correctly recovered from sessionStorage
  await page.reload();

  await waitForReplayRunning(page);
  const replay2 = await getReplaySnapshot(page);

  expect(replay2.recordingMode).toEqual('session');
  expect(replay2.session?.sampled).toEqual('buffer');
  expect(replay2.session?.segmentId).toBeGreaterThan(0);
});
