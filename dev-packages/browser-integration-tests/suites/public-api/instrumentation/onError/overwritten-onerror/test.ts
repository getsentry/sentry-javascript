import { expect } from '@playwright/test';
import { sentryTest } from '../../../../../utils/fixtures';
import { envelopeRequestParser, runScriptInSandbox, waitForErrorRequest } from '../../../../../utils/helpers';

sentryTest(
  'should catch thrown errors when `window.onerror` is overwritten after init',
  async ({ getLocalTestUrl, page, browserName }) => {
    if (browserName === 'webkit') {
      // This test fails on Webkit as errors thrown from `runScriptInSandbox` are Script Errors and skipped by Sentry
      sentryTest.skip();
    }

    const url = await getLocalTestUrl({ testDir: __dirname });

    await page.goto(url);

    const errorRequestPromise = waitForErrorRequest(page);

    await runScriptInSandbox(page, {
      content: `
      throw new Error('realError');
      `,
    });

    const eventData = envelopeRequestParser(await errorRequestPromise);

    expect(eventData.exception?.values?.[0]).toMatchObject({
      type: 'Error',
      value: 'realError',
      mechanism: {
        type: 'auto.browser.global_handlers.onerror',
        handled: false,
      },
    });
    expect(await page.evaluate(() => (window as unknown as { onErrorCalls: number }).onErrorCalls)).toBe(1);
  },
);
