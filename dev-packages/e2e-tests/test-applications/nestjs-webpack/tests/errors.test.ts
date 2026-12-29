import { expect, test } from '@playwright/test';
import { waitForError } from '@sentry-internal/test-utils';

const APP_NAME = 'nestjs-webpack';

test('Sends an exception with the release injected by the webpack plugin', async ({ baseURL }) => {
  const errorEventPromise = waitForError(APP_NAME, event => {
    return !event.type && event.exception?.values?.[0]?.value === 'This is an exception with id 123';
  });

  const response = await fetch(`${baseURL}/test-exception/123`);
  expect(response.status).toBe(500);

  const errorEvent = await errorEventPromise;

  expect(errorEvent.exception?.values?.[0]?.mechanism).toEqual({
    handled: false,
    type: 'auto.http.nestjs.default_filter',
  });
  expect(errorEvent.transaction).toEqual('GET /test-exception/:id');

  // Set by the release injection of `sentryWebpackPlugin` from `@sentry/nestjs/webpack`.
  expect(errorEvent.release).toBe('nestjs-webpack-e2e');
});

// One listener sees the events in the order of their arrival. With two listeners, the marker can resolve first.
test('Does not send a subclass of IntrinsicException', async ({ baseURL }) => {
  let errorEventOccurred = false;

  const markerPromise = waitForError(APP_NAME, event => {
    const value = event.exception?.values?.[0]?.value;
    if (value === 'Expected intrinsic exception') {
      errorEventOccurred = true;
    }

    return value === 'This is an exception with id 456';
  });

  const response = await fetch(`${baseURL}/test-intrinsic-exception`);
  expect(response.status).toBe(500);

  await fetch(`${baseURL}/test-exception/456`);
  await markerPromise;

  expect(errorEventOccurred).toBe(false);
});
