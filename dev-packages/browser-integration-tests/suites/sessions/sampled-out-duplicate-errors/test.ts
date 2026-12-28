import { expect } from '@playwright/test';
import { sentryTest } from '../../../utils/fixtures';
import { startCountingEnvelopes } from '../../../utils/helpers';

// `sampleRate` is 0.5, see `init.js`.
const SAMPLED_OUT = 0.9;
const SAMPLED_IN = 0.1;

sentryTest('sends an error that repeats a sampled-out error', async ({ getLocalTestUrl, page }) => {
  const url = await getLocalTestUrl({ testDir: __dirname });
  await page.goto(url);
  const getErrorCount = startCountingEnvelopes(page, 'event');

  await page.evaluate(`window.captureDatabaseErrors([${SAMPLED_OUT}, ${SAMPLED_IN}, ${SAMPLED_IN}])`);
  await page.evaluate('window.Sentry.getClient().flush()');

  expect(getErrorCount()).toBe(1);
});

[
  { previousError: 'a sampled-out error', sampleRolls: [SAMPLED_OUT, SAMPLED_OUT, SAMPLED_OUT] },
  { previousError: 'an error that is sent', sampleRolls: [SAMPLED_IN, SAMPLED_OUT] },
].forEach(({ previousError, sampleRolls }) => {
  sentryTest(
    `does not call \`beforeSend\` again for a sampled-out error that repeats ${previousError}`,
    async ({ getLocalTestUrl, page }) => {
      const url = await getLocalTestUrl({ testDir: __dirname });
      await page.goto(url);

      await page.evaluate(`window.captureDatabaseErrors([${sampleRolls.join(', ')}])`);
      await page.evaluate('window.Sentry.getClient().flush()');

      expect(await page.evaluate('window.beforeSendCalls')).toBe(1);
    },
  );
});
