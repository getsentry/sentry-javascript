import { expect } from '@playwright/test';
import { sentryTest } from '../../../../utils/fixtures';
import { getReplaySnapshot, shouldSkipReplayTest, waitForReplayRunning } from '../../../../utils/replayHelpers';

sentryTest.skip(shouldSkipReplayTest(), 'Requires Replay');

sentryTest(
  '[error-mode] should not flush if error event is ignored in beforeErrorSampling',
  async ({ getLocalTestUrl, page, browserName, forceFlushReplay }) => {
    // Skipping this in webkit because it is flakey there
    if (browserName === 'webkit') {
      sentryTest.skip();
    }

    const url = await getLocalTestUrl({ testDir: __dirname });

    await page.goto(url);
    await waitForReplayRunning(page);

    await page.locator('#drop').click();
    await forceFlushReplay();

    expect(await getReplaySnapshot(page)).toEqual(
      expect.objectContaining({
        _isEnabled: true,
        _isPaused: false,
        recordingMode: 'buffer',
      }),
    );
  },
);
