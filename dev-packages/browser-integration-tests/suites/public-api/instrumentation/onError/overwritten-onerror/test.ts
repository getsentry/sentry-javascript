import { expect } from '@playwright/test';
import type { Event } from '@sentry/core';
import { sentryTest } from '../../../../../utils/fixtures';
import { getFirstSentryEnvelopeRequest, runScriptInSandbox } from '../../../../../utils/helpers';

sentryTest(
  'should catch thrown errors when `window.onerror` is overwritten after init',
  async ({ getLocalTestUrl, page, browserName }) => {
    if (browserName === 'webkit') {
      // This test fails on Webkit as errors thrown from `runScriptInSandbox` are Script Errors and skipped by Sentry
      sentryTest.skip();
    }

    const url = await getLocalTestUrl({ testDir: __dirname });

    await page.goto(url);

    await page.evaluate(() => {
      (window as unknown as { onErrorCalls: number }).onErrorCalls = 0;
      window.onerror = () => {
        (window as unknown as { onErrorCalls: number }).onErrorCalls++;
      };
    });

    const errorEventPromise = getFirstSentryEnvelopeRequest<Event>(page);

    await runScriptInSandbox(page, {
      content: `
      throw new Error('realError');
      `,
    });

    const eventData = await errorEventPromise;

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
