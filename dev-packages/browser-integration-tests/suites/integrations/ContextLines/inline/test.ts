import { expect } from '@playwright/test';
import { sentryTest } from '../../../../utils/fixtures';
import { envelopeRequestParser, waitForErrorRequestOnUrl } from '../../../../utils/helpers';

sentryTest(
  'should add source context lines around stack frames from errors in Html inline JS',
  async ({ getLocalTestUrl, page }) => {
    const url = await getLocalTestUrl({ testDir: __dirname });

    const eventReqPromise = waitForErrorRequestOnUrl(page, url);
    await page.waitForFunction('window.Sentry');

    const clickPromise = page.locator('#inline-error-btn').click();

    const [req] = await Promise.all([eventReqPromise, clickPromise]);

    const eventData = envelopeRequestParser(req);

    expect(eventData.exception?.values).toHaveLength(1);

    const exception = eventData.exception?.values?.[0];

    expect(exception).toMatchObject({
      stacktrace: {
        frames: [
          {
            pre_context: ['<html>', '<head>', '    <meta charset="utf-8">', '  </head>', '  <body>'],
            context_line:
              '    <button id="inline-error-btn" onclick="throw new Error(\'Error with context lines\');">Click me</button>',
            post_context: [
              expect.stringContaining('<script'), // this line varies in the test based on tarball/cdn bundle (+variants)
              '  <footer>Some text...</footer>',
              '',
              '</body>',
              '</html>',
            ],
          },
        ],
      },
    });
  },
);
