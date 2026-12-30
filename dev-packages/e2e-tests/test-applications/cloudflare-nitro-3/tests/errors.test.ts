import { expect, test } from '@playwright/test';
import { waitForError, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { URL_PATH } from '@sentry/conventions/attributes';

const APP_NAME = 'cloudflare-nitro-3';

test('captures an error of a route once, in the trace of its request', async ({ request }) => {
  const errorEventPromise = waitForError(
    APP_NAME,
    event => event.exception?.values?.some(exception => exception.value === 'Error of 42') ?? false,
  );
  const segmentSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span => span.is_segment === true && span.attributes[URL_PATH]?.value === '/api/errors/42',
  );

  const response = await request.get('/api/errors/42');
  expect(response.status()).toBe(500);

  const [errorEvent, segmentSpan] = await Promise.all([errorEventPromise, segmentSpanPromise]);
  expect(errorEvent.transaction).toBe('GET /api/errors/:id');
  expect(errorEvent.contexts?.trace?.trace_id).toBe(segmentSpan.trace_id);
  expect(errorEvent.exception?.values?.at(-1)?.mechanism).toMatchObject({
    handled: false,
    type: 'auto.function.nitro.captureErrorHook',
  });
  expect(errorEvent.sdk?.name).toBe('sentry.javascript.nitro');
});
