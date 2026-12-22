import { expect, test } from '@playwright/test';
import { waitForError, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { APP_NAME } from './constants';

const CLIENT_IP = '203.0.113.7';

test('sends the client IP address by default', async ({ request }) => {
  const errorPromise = waitForError(
    APP_NAME,
    event => event.exception?.values?.[0]?.value === 'Client IP error tracked',
  );
  const spanPromise = waitForStreamedSpan(APP_NAME, span => span.is_segment && span.name === 'GET /client-ip/tracked');

  await request.get('/client-ip/tracked', { headers: { 'x-forwarded-for': CLIENT_IP } });

  expect((await errorPromise).user?.ip_address).toBe(CLIENT_IP);
  expect((await spanPromise).attributes['user.ip_address']).toEqual({ type: 'string', value: expect.any(String) });
});

test('does not send the client IP address with `trackClientIp: false`', async ({ request }) => {
  const errorPromise = waitForError(
    APP_NAME,
    event => event.exception?.values?.[0]?.value === 'Client IP error untracked',
  );
  const spanPromise = waitForStreamedSpan(
    APP_NAME,
    span => span.is_segment && span.name === 'GET /client-ip/untracked',
  );

  await request.get('/client-ip/untracked', { headers: { 'x-forwarded-for': CLIENT_IP } });

  expect((await errorPromise).user?.ip_address).toBeUndefined();
  expect((await spanPromise).attributes['user.ip_address']).toBeUndefined();
});
