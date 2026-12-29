import { expect } from '@playwright/test';
import type { Event } from '@sentry/core';
import { sentryTest } from '../../../../../utils/fixtures';
import { getFirstSentryEnvelopeRequest, runScriptInSandbox } from '../../../../../utils/helpers';

sentryTest(
  'should catch onerror calls with non-string first argument gracefully',
  async ({ getLocalTestUrl, page }) => {
    const url = await getLocalTestUrl({ testDir: __dirname });

    await page.goto(url);

    const errorEventPromise = getFirstSentryEnvelopeRequest<Event>(page);

    await runScriptInSandbox(page, {
      content: `
        throw {
          type: 'Error',
          otherKey: 'otherValue',
        };
      `,
    });

    const eventData = await errorEventPromise;

    expect(eventData.exception?.values).toHaveLength(1);
    expect(eventData.exception?.values?.[0]).toMatchObject({
      type: 'Error',
      value: 'Object captured as exception with keys: otherKey, type',
      mechanism: {
        type: 'auto.browser.global_handlers.onerror',
        handled: false,
      },
      stacktrace: {
        frames: expect.any(Array),
      },
    });
  },
);
