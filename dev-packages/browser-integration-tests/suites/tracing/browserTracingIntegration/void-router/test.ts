import { expect } from '@playwright/test';
import { URL_FULL } from '@sentry/conventions/attributes';
import { sentryTest } from '../../../../utils/fixtures';
import { shouldSkipTracingTest } from '../../../../utils/helpers';
import { getSpanOp, waitForStreamedSpan } from '../../../../utils/spanUtils';

sentryTest(
  'names the pageload when Void knows its pages only after `Sentry.init()`',
  async ({ getLocalTestUrl, page }) => {
    sentryTest.skip(shouldSkipTracingTest() || !!process.env.PW_BUNDLE?.startsWith('bundle'));

    const url = await getLocalTestUrl({ testDir: __dirname });
    await page.route('**/users/42', route => route.fulfill({ json: {} }));

    const pageloadPromise = waitForStreamedSpan(page, span => getSpanOp(span) === 'pageload');
    await page.goto(url);
    const pageload = await pageloadPromise;
    expect(pageload.name).toBe('/');
    // The app set it in `beforeStartSpan`.
    expect(pageload.attributes[URL_FULL]?.value).toBe('filtered');

    const navigationPromise = waitForStreamedSpan(page, span => getSpanOp(span) === 'navigation');
    await page.locator('#visit').click();
    expect((await navigationPromise).name).toBe('custom');
  },
);
