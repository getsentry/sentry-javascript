import { expect } from '@playwright/test';
import type { ReplayContainer } from '@sentry/replay/build/npm/types/types';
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

  // Replay switches to session mode only after it sent the buffer
  await page.waitForFunction(() => {
    const replay = (window as unknown as Window & { Replay: { _replay: ReplayContainer } }).Replay._replay;
    return replay.isEnabled() && replay.recordingMode === 'session';
  });
  const replay1 = await getReplaySnapshot(page);

  expect(replay1.recordingMode).toEqual('session');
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
