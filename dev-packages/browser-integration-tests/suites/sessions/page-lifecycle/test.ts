import { expect } from '@playwright/test';
import type { SerializedSession } from '@sentry/core';
import { sentryTest } from '../../../utils/fixtures';
import {
  envelopeRequestParser,
  envelopeUrlRegex,
  getEnvelopeType,
  getMultipleSentryEnvelopeRequests,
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

    const initialSessions: SerializedSession[] = [];
    page.on('request', request => {
      if (envelopeUrlRegex.test(request.url()) && request.postData() && getEnvelopeType(request) === 'session') {
        const session = envelopeRequestParser<SerializedSession>(request);
        if (session.init) {
          initialSessions.push(session);
        }
      }
    });

    const sessionsPromise = getMultipleSentryEnvelopeRequests<SerializedSession>(page, 10, {
      url,
      envelopeType: 'session',
      timeout: 4000,
    });

    const eventsPromise = waitForErrorRequest(page, e => e.message === 'Test error from manual session');

    await page.waitForSelector('#navigate');

    await page.locator('#navigate').click();
    await page.locator('#navigate').click();
    await page.locator('#navigate').click();

    const sessions = (await sessionsPromise).filter(session => session.init);

    expect(sessions.length).toBe(1);
    expect(sessions[0].init).toBe(true);

    // Starting a session manually should add exactly one new session.
    const manualSessionPromise = waitForSession(page, session => !!session.init);
    await page.locator('#manual-session').click();

    await manualSessionPromise;
    const event = envelopeRequestParser(await eventsPromise);

    expect(initialSessions.length).toBe(2);
    expect(initialSessions[0].init).toBe(true);
    expect(initialSessions[1].init).toBe(true);
    expect(initialSessions[1].sid).not.toBe(initialSessions[0].sid);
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
