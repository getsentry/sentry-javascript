import { expect } from '@playwright/test';
import { sentryTest } from '../../../utils/fixtures';
import { envelopeRequestParser, waitForErrorRequest } from '../../../utils/helpers';

// `is-network-error` (and `p-retry`, which uses it) only treats WebKit's "Load failed" as a network error
// when the error has no stack, so the SDK must not add one to the error the app gets.
sentryTest(
  'sends a call-site stack for a fetch error without one, without adding it to the error',
  async ({ getLocalTestUrl, page, browserName }) => {
    // Only WebKit rejects fetch network errors without a stack
    if (browserName !== 'webkit') {
      sentryTest.skip();
    }

    const url = await getLocalTestUrl({ testDir: __dirname });
    const reqPromise = waitForErrorRequest(page);

    await page.goto(url);
    await page.evaluate('fetchAndCapture()');

    const eventData = envelopeRequestParser(await reqPromise);

    expect(eventData.exception?.values?.[0]).toMatchObject({
      type: 'TypeError',
      value: 'Load failed (sentry-test-external.io)',
      stacktrace: {
        frames: expect.arrayContaining([
          expect.objectContaining({ filename: expect.stringContaining('subject.bundle.js') }),
        ]),
      },
    });
    expect(await page.evaluate('window.fetchErrorHasStack')).toBe(false);
  },
);
