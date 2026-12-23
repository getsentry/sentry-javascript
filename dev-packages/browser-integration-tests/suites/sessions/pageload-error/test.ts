import { expect } from '@playwright/test';
import type { SerializedSession } from '@sentry/core';
import { sentryTest } from '../../../utils/fixtures';
import { envelopeRequestParser, waitForSession } from '../../../utils/helpers';

sentryTest('sends an unhandled session only once', async ({ getLocalTestUrl, page }) => {
  const sessions: SerializedSession[] = [];
  page.on('request', req => {
    if (req.postData()?.includes('"type":"session"')) {
      sessions.push(envelopeRequestParser<SerializedSession>(req));
    }
  });

  const url = await getLocalTestUrl({ testDir: __dirname });

  const erroredSessionPromise = waitForSession(page, s => s.status === 'unhandled');
  await page.goto(url);
  const erroredSession = await erroredSessionPromise;

  // Callbacks run in order, so the SDK's deferred initial send has happened once this resolves.
  // Like the SDK, fall back to `setTimeout` because WebKit has no `requestIdleCallback`.
  await page.evaluate(
    () => new Promise<void>(resolve => (window.requestIdleCallback || window.setTimeout)(() => resolve())),
  );
  await page.locator('#set-user').click();

  // The navigation session is sent after the errored session was ended.
  const navigationSessionPromise = waitForSession(page, s => s.sid !== erroredSession.sid);
  await page.locator('#navigate').click();
  const navigationSession = await navigationSessionPromise;

  expect(erroredSession).toEqual(expect.objectContaining({ init: true, errors: 1, status: 'unhandled' }));
  expect(navigationSession).toEqual(expect.objectContaining({ init: true, errors: 0, status: 'ok', did: '1337' }));
  expect(sessions.filter(s => s.sid === erroredSession.sid)).toEqual([erroredSession]);
});
