import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { sentryTest } from '../../../utils/fixtures';
import { startCountingEnvelopes } from '../../../utils/helpers';

// `sampleRate` is 0.5, see `init.js`.
const SAMPLED_OUT = 0.9;
const SAMPLED_IN = 0.1;

async function captureErrors(page: Page, errors: [message: string, sampleRoll: number][]): Promise<void> {
  await page.evaluate(`window.captureErrors(${JSON.stringify(errors)})`);
  await page.evaluate('window.Sentry.getClient().flush()');
}

sentryTest('sends an error that repeats a sampled-out error', async ({ getLocalTestUrl, page }) => {
  const url = await getLocalTestUrl({ testDir: __dirname });
  await page.goto(url);
  const getErrorCount = startCountingEnvelopes(page, 'event');

  await captureErrors(page, [
    ['database is down', SAMPLED_OUT],
    ['database is down', SAMPLED_IN],
    ['database is down', SAMPLED_IN],
  ]);

  expect(getErrorCount()).toBe(1);
});

sentryTest(
  'drops an error that repeats the last sent error after a sampled-out error',
  async ({ getLocalTestUrl, page }) => {
    const url = await getLocalTestUrl({ testDir: __dirname });
    await page.goto(url);
    const getErrorCount = startCountingEnvelopes(page, 'event');

    await captureErrors(page, [
      ['database is down', SAMPLED_IN],
      ['cache is down', SAMPLED_OUT],
      ['database is down', SAMPLED_IN],
    ]);

    expect(getErrorCount()).toBe(1);
  },
);

[
  { previousError: 'a sampled-out error', sampleRolls: [SAMPLED_OUT, SAMPLED_OUT, SAMPLED_OUT] },
  { previousError: 'an error that is sent', sampleRolls: [SAMPLED_IN, SAMPLED_OUT] },
].forEach(({ previousError, sampleRolls }) => {
  sentryTest(
    `does not call \`beforeSend\` again for a sampled-out error that repeats ${previousError}`,
    async ({ getLocalTestUrl, page }) => {
      const url = await getLocalTestUrl({ testDir: __dirname });
      await page.goto(url);

      await captureErrors(
        page,
        sampleRolls.map((sampleRoll): [string, number] => ['database is down', sampleRoll]),
      );

      expect(await page.evaluate('window.beforeSendCalls')).toBe(1);
    },
  );
});
