import { expect } from '@playwright/test';
import type { Event } from '@sentry/core';
import { sentryTest } from '../../../../../utils/fixtures';
import { getFirstSentryEnvelopeRequest, runScriptInSandbox } from '../../../../../utils/helpers';

sentryTest('should catch syntax errors', async ({ getLocalTestUrl, page, browserName }) => {
  const url = await getLocalTestUrl({ testDir: __dirname });

  await page.goto(url);

  const errorEventPromise = getFirstSentryEnvelopeRequest<Event>(page);

  await runScriptInSandbox(page, {
    content: `
      foo{}; // SyntaxError
    `,
  });

  const eventData = await errorEventPromise;

  expect(eventData.exception?.values).toHaveLength(1);
  expect(eventData.exception?.values?.[0]).toMatchObject({
    type: 'SyntaxError',
    value:
      browserName === 'webkit'
        ? "Unexpected token '{'"
        : "Failed to execute 'appendChild' on 'Node': Unexpected token '{'",
    mechanism: {
      type: 'auto.browser.global_handlers.onerror',
      handled: false,
    },
    stacktrace: {
      frames: expect.any(Array),
    },
  });
});
