import { expect, test } from '@playwright/test';
import { waitForError } from '@sentry-internal/test-utils';

test('Should record exceptions for an API route that is a CommonJS module', async ({ request }) => {
  const errorEventPromise = waitForError('nextjs-14', errorEvent => {
    return errorEvent?.exception?.values?.[0]?.value === 'commonjs-api-route-error';
  });

  await request.get('/api/commonjs-endpoint').catch(() => {
    // noop
  });

  const errorEvent = await errorEventPromise;

  expect(errorEvent.exception?.values?.[0]?.mechanism?.type).toBe('auto.http.nextjs.api_handler');
  expect(errorEvent.exception?.values?.[0]?.mechanism?.handled).toBe(false);
  expect(errorEvent.transaction).toBe('GET /api/commonjs-endpoint');
});
