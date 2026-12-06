import { expect } from '@playwright/test';
import { sentryTest } from '../../../../utils/fixtures';
import {
  getFullRecordingSnapshots,
  normalize,
  shouldSkipReplayTest,
  waitForReplayRequest,
} from '../../../../utils/replayHelpers';

sentryTest.skip(shouldSkipReplayTest(), 'Requires Replay');

sentryTest('replay should handle unicode characters', async ({ getLocalTestUrl, page }) => {
  const reqPromise0 = waitForReplayRequest(page, 0);

  const url = await getLocalTestUrl({ testDir: __dirname });

  await page.goto(url);
  const snapshots = getFullRecordingSnapshots(await reqPromise0);

  expect(snapshots.length).toEqual(1);

  expect(normalize(snapshots[0])).toMatchSnapshot('unicode-uncompressed.json');
});
