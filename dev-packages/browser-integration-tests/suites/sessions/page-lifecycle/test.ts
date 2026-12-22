import { expect } from '@playwright/test';
import type { SerializedSession } from '@sentry/core';
import { sentryTest } from '../../../utils/fixtures';
import {
  envelopeRequestParser,
  envelopeUrlRegex,
  getEnvelopeType,
  waitForErrorRequest,
  waitForSession,
} from '../../../utils/helpers';

sentryTest('starts a session on pageload with page lifecycle (default).', async ({ getLocalTestUrl, page }) => {
  const url = await getLocalTestUrl({ testDir: __dirname });

  const sessionPromise = waitForSession(page, s => !!s.init && s.status === 'ok');
  await page.goto(url);
  const session = await sessionPromise;

  expect(session).toBeDefined();
  expect(session).toEqual({
    attrs: {
      environment: 'production',
      ip_address: '{{auto}}',
      release: '0.1',
      user_agent: expect.any(String),
    },
    errors: 0,
    init: true,
    sid: expect.any(String),
    started: expect.any(String),
    status: 'ok',
    timestamp: expect.any(String),
  });
});

sentryTest(
  "doesn't start a new session on pushState navigation with page lifecycle (default).",
  async ({ getLocalTestUrl, page }) => {
    const url = await getLocalTestUrl({ testDir: __dirname });

    const initSessionIds: string[] = [];
    page.on('request', req => {
      if (envelopeUrlRegex.test(req.url()) && getEnvelopeType(req) === 'session') {
        const session = envelopeRequestParser<SerializedSession>(req);
        if (session.init) {
          initSessionIds.push(session.sid);
        }
      }
    });

    const pageloadSessionPromise = waitForSession(page, session => !!session.init);
    const eventsPromise = waitForErrorRequest(page, e => e.message === 'Test error from manual session');

    await page.goto(url);
    const pageloadSession = await pageloadSessionPromise;

    await page.locator('#navigate').click();
    await page.locator('#navigate').click();
    await page.locator('#navigate').click();

    // Starting a session manually should create a different session.
    const manualSessionPromise = waitForSession(page, session => !!session.init && session.sid !== pageloadSession.sid);
    await page.locator('#manual-session').click();

    const manualSession = await manualSessionPromise;
    const event = envelopeRequestParser(await eventsPromise);

    // A session from a navigation would be sent before the manual session.
    expect(initSessionIds).toEqual([pageloadSession.sid, manualSession.sid]);
    expect(event).toEqual(
      expect.objectContaining({
        level: 'error',
        message: 'Test error from manual session',
      }),
    );
  },
);

sentryTest('Updates the session when an error is thrown', async ({ getLocalTestUrl, page }) => {
  const url = await getLocalTestUrl({ testDir: __dirname });

  const initialSessionPromise = waitForSession(page, s => !!s.init && s.status === 'ok');
  await page.goto(url);
  const initialSession = await initialSessionPromise;

  // for good measure, throw in a few navigations
  await page.locator('#navigate').click();
  await page.locator('#navigate').click();
  await page.locator('#navigate').click();

  const updatedSessionPromise = waitForSession(page, s => !s.init && s.status !== 'ok');
  await page.locator('#error').click();
  const updatedSession = await updatedSessionPromise;

  expect(updatedSession).toEqual({
    ...initialSession,
    errors: 1,
    init: false,
    status: 'unhandled',
    timestamp: expect.any(String),
  });
});
