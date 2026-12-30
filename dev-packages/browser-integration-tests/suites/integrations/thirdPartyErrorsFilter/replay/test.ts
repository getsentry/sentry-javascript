import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { sentryTest } from '../../../../utils/fixtures';
import { envelopeRequestParser, waitForErrorRequest } from '../../../../utils/helpers';

const bundle = process.env.PW_BUNDLE || '';
// thirdPartyErrorFilterIntegration is only available in the NPM package
if (bundle.startsWith('bundle')) {
  sentryTest.skip();
}

sentryTest(
  'tags an input setter error from a third-party script as third-party code while Replay records',
  async ({ getLocalTestUrl, page }) => {
    const url = await getLocalTestUrl({ testDir: __dirname });

    await page.route('**/thirdPartyScript.js', route =>
      route.fulfill({
        status: 200,
        body: readFileSync(join(__dirname, 'thirdPartyScript.js')),
      }),
    );

    const errorEventPromise = waitForErrorRequest(page, e => e.exception?.values?.[0]?.type === 'TypeError');

    await page.goto(url);

    const errorEvent = envelopeRequestParser(await errorEventPromise);
    expect(errorEvent.exception?.values?.[0]?.stacktrace?.frames).toContainEqual(
      expect.objectContaining({ function: 'set', filename: expect.stringContaining('init.bundle.js') }),
    );
    expect(errorEvent.tags?.third_party_code).toBe(true);
  },
);
