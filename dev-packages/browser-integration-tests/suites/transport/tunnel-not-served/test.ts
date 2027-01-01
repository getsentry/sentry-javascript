import { expect } from '@playwright/test';
import { getTunnelPath } from '@sentry/core';
import { sentryTest, TEST_HOST } from '../../../utils/fixtures';
import { hasDebugLogs } from '../../../utils/helpers';

const TUNNEL_PATH = getTunnelPath('https://public@dsn.ingest.sentry.io/1337')!;

sentryTest('warns once without `debug: true` when nothing serves the tunnel', async ({ getLocalTestUrl, page }) => {
  sentryTest.skip(!hasDebugLogs());

  const warnings: string[] = [];
  page.on('console', message => {
    if (message.type() === 'warning') {
      warnings.push(message.text());
    }
  });
  const url = await getLocalTestUrl({ testDir: __dirname });
  await page.route(`${TEST_HOST}${TUNNEL_PATH}`, route => route.fulfill({ status: 405 }));

  await page.goto(url);
  await page.waitForFunction('window._testDone');

  expect(warnings).toEqual([
    expect.stringContaining(`[Sentry] The tunnel "${TUNNEL_PATH}" answered with status 405, so events are being lost.`),
  ]);
});
