import { HTTP_ROUTE, SENTRY_ORIGIN, URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER } from '@sentry/conventions/op';
import { expect, test } from '@playwright/test';
import { getSpanOp, waitForEnvelopeItem, waitForError, waitForStreamedSpan } from '@sentry-internal/test-utils';
import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';
import { isViteServer } from './isViteServer';
import { SERVER_ORIGIN } from './runtime';

type EnvelopeItem = Parameters<Parameters<typeof waitForEnvelopeItem>[1]>[0];
type SentryErrorEvent = Awaited<ReturnType<typeof waitForError>>;

const ERROR_MESSAGE = 'Nuxt 5 module handler error';
// The Vite server has no Nitro error hook, so its capture needs its own mechanism.
const ERROR_MECHANISM = isViteServer ? 'auto.function.nuxt.server_handler' : 'auto.function.nuxt.nitro';
// The test requests this path after the failing handler, so its root span arrives after every event of the failing
// request.
const BARRIER_PATH = '/module-handler/user/error-barrier';

function getErrorEvents([header, payload]: EnvelopeItem): SentryErrorEvent[] {
  return header.type === 'event' ? [payload as SentryErrorEvent] : [];
}

function getStreamedSpans([header, payload]: EnvelopeItem): SerializedStreamedSpan[] {
  return header.type === 'span' ? (payload as { items: SerializedStreamedSpan[] }).items : [];
}

test('sends a server root span with the route of a module handler', async ({ request }) => {
  test.fail(
    isViteServer,
    'Known bug: the Vite server sets no route for a module handler, so the root span name is `GET`',
  );

  const rootSpanPromise = waitForStreamedSpan(
    'nuxt-5',
    span => !!span.is_segment && span.attributes[URL_PATH]?.value === '/module-handler/user/42',
  );

  const response = await request.get('/module-handler/user/42');

  const rootSpan = await rootSpanPromise;

  expect(response.status()).toBe(200);
  expect(rootSpan.name).toBe('GET /module-handler/user/:id');
  expect(rootSpan.status).toBe('ok');
  expect(getSpanOp(rootSpan)).toBe(HTTP_SERVER);
  expect(rootSpan.attributes[SENTRY_ORIGIN]?.value).toBe(SERVER_ORIGIN);
  expect(rootSpan.attributes[HTTP_ROUTE]).toEqual({ type: 'string', value: '/module-handler/user/:id' });
});

test('captures an error that a module handler throws exactly once', async ({ request }) => {
  test.fail(isViteServer, 'Known bug: the Vite server has no error hook, so the SDK captures no handler error');

  // One listener for events and spans, so it has every event that the proxy received before the barrier span.
  const receivedErrors: SentryErrorEvent[] = [];
  const barrierPromise = waitForEnvelopeItem('nuxt-5', envelopeItem => {
    receivedErrors.push(...getErrorEvents(envelopeItem));
    return getStreamedSpans(envelopeItem).some(
      span => span.is_segment && span.attributes[URL_PATH]?.value === BARRIER_PATH,
    );
  });

  const response = await request.get('/module-handler/error');
  await request.get(BARRIER_PATH);
  await barrierPromise;

  const handlerErrors = receivedErrors.filter(errorEvent =>
    errorEvent.exception?.values?.some(value => value.value === ERROR_MESSAGE),
  );
  const exceptions = handlerErrors[0]?.exception?.values;

  expect(response.status()).toBe(500);
  expect(handlerErrors).toHaveLength(1);
  expect(handlerErrors[0]?.transaction).toBe('GET /module-handler/error');
  expect(exceptions?.at(-1)?.mechanism?.handled).toBe(false);
  expect(exceptions?.at(-1)?.mechanism?.type).toBe(ERROR_MECHANISM);
});
