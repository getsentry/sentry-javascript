import { HTTP_RESPONSE_STATUS_CODE, SENTRY_ORIGIN, URL_PATH } from '@sentry/conventions/attributes';
import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, test } from '@playwright/test';
import {
  collectStreamedSpansUntilSegment,
  waitForEnvelopeItem,
  waitForError,
  waitForStreamedSpan,
} from '@sentry-internal/test-utils';
import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';
import { isViteServer, NITRO_ONLY } from './isViteServer';

type EnvelopeItem = Parameters<Parameters<typeof waitForEnvelopeItem>[1]>[0];
type SentryErrorEvent = Awaited<ReturnType<typeof waitForError>>;

const SSR_ERROR_PATH = '/ssr-error';
const SSR_ERROR_MESSAGE = 'Nuxt 4 SSR error';

function getErrorEvents([header, payload]: EnvelopeItem): SentryErrorEvent[] {
  return header.type === 'event' ? [payload as SentryErrorEvent] : [];
}

function getStreamedSpans([header, payload]: EnvelopeItem): SerializedStreamedSpan[] {
  return header.type === 'span' ? (payload as { items: SerializedStreamedSpan[] }).items : [];
}

function hasErrorMessage(errorEvent: SentryErrorEvent, message: string): boolean {
  return !!errorEvent.exception?.values?.some(value => value.value?.startsWith(message));
}

function waitForRootSpan() {
  return waitForStreamedSpan(
    'nuxt-4',
    span => !!span.is_segment && span.attributes[URL_PATH]?.value === SSR_ERROR_PATH,
  );
}

/** Requests `url` and returns the error events that arrive until the SDK is done with that request. */
async function collectErrorsDuringRequest(request: APIRequestContext, url: string): Promise<SentryErrorEvent[]> {
  // The root span of this second request arrives after every event of the first one. The path is unique, because tests
  // run in parallel.
  const barrierPath = `/test-param/${randomUUID()}`;
  const receivedErrors: SentryErrorEvent[] = [];
  const barrierPromise = waitForEnvelopeItem('nuxt-4', envelopeItem => {
    receivedErrors.push(...getErrorEvents(envelopeItem));
    return getStreamedSpans(envelopeItem).some(
      span => span.is_segment && span.attributes[URL_PATH]?.value === barrierPath,
    );
  });

  await request.get(url);
  await request.get(barrierPath);
  await barrierPromise;

  return receivedErrors;
}

test.describe('page that fails during SSR', () => {
  test('captures the error exactly once', async ({ request }) => {
    const requestId = `${Date.now()}`;

    const receivedErrors = await collectErrorsDuringRequest(request, `${SSR_ERROR_PATH}?id=${requestId}`);

    const errorsOfRequest = receivedErrors.filter(errorEvent =>
      hasErrorMessage(errorEvent, `${SSR_ERROR_MESSAGE} ${requestId}`),
    );

    expect(errorsOfRequest).toHaveLength(1);
  });

  test('reports the error through the Nitro error hook', async ({ request }) => {
    test.skip(isViteServer, NITRO_ONLY);

    const errorPromise = waitForError('nuxt-4', errorEvent => hasErrorMessage(errorEvent, SSR_ERROR_MESSAGE));

    await request.get(SSR_ERROR_PATH);

    const errorEvent = await errorPromise;

    expect(errorEvent.transaction).toBe(`GET ${SSR_ERROR_PATH}`);
    expect(errorEvent.exception?.values?.map(value => value.mechanism)).toEqual([
      { handled: true, type: 'chained', exception_id: 1, parent_id: 0, source: 'cause' },
      { handled: false, type: 'auto.function.nuxt.nitro', exception_id: 0 },
    ]);
  });

  test('reports the error from the failed render on the Vite server', async ({ request }) => {
    test.skip(!isViteServer, 'Vite server only: Nitro reports the error through its error hook');

    const errorPromise = waitForError('nuxt-4', errorEvent => hasErrorMessage(errorEvent, SSR_ERROR_MESSAGE));

    await request.get(SSR_ERROR_PATH);

    const errorEvent = await errorPromise;

    expect(errorEvent.transaction).toBe(`GET ${SSR_ERROR_PATH}`);
    expect(errorEvent.exception?.values?.map(value => value.mechanism)).toEqual([
      { handled: true, type: 'chained', exception_id: 1, parent_id: 0, source: 'cause' },
      { handled: false, type: 'auto.function.nuxt.render', exception_id: 0 },
    ]);
  });

  test('captures a 4xx error that the app does not throw on purpose', async ({ request }) => {
    const errorPromise = waitForError('nuxt-4', errorEvent => hasErrorMessage(errorEvent, 'Nuxt 4 upstream 401'));

    const response = await request.get('/ssr-upstream-401');
    const errorEvent = await errorPromise;

    expect(response.status()).toBe(401);
    expect(errorEvent.transaction).toBe('GET /ssr-upstream-401');
  });

  test('does not capture the 404 of a URL that matches no page', async ({ request }) => {
    const receivedErrors = await collectErrorsDuringRequest(request, '/products/unknown');

    expect(receivedErrors.filter(errorEvent => hasErrorMessage(errorEvent, 'Page not found'))).toEqual([]);
  });

  test('marks the root span as errored', async ({ request }) => {
    const rootSpanPromise = waitForRootSpan();

    await request.get(SSR_ERROR_PATH);

    const rootSpan = await rootSpanPromise;

    expect(rootSpan.status).toBe('error');
    expect(rootSpan.attributes[HTTP_RESPONSE_STATUS_CODE]).toEqual({ type: 'integer', value: 500 });
  });

  test('sends a span for the failed render and a `renderErrorPage` span for the render of the error page', async ({
    request,
  }) => {
    const spansPromise = collectStreamedSpansUntilSegment(
      'nuxt-4',
      span => span.attributes[URL_PATH]?.value === SSR_ERROR_PATH,
      span => span.name === 'renderErrorPage',
    );

    await request.get(SSR_ERROR_PATH);

    const spans = await spansPromise;
    const rootSpan = spans.find(span => span.is_segment);
    const renderSpans = spans
      .filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.function.nuxt.render')
      .map(span => ({
        name: span.name,
        status: span.status,
        isChildOfRoot: span.parent_span_id === rootSpan?.span_id,
      }));

    expect(renderSpans).toEqual([
      { name: 'renderPage', status: 'error', isChildOfRoot: true },
      { name: 'renderErrorPage', status: 'ok', isChildOfRoot: true },
    ]);
  });

  test('names the root span after the page route', async ({ request }) => {
    test.fail(
      true,
      'Known bug: the root span of a failed render gets no page route. On Nitro, it takes the name of the internal `/__nuxt_error` request. On the Vite server, the name is `GET`',
    );

    const rootSpanPromise = waitForRootSpan();

    await request.get(SSR_ERROR_PATH);

    const rootSpan = await rootSpanPromise;

    expect(rootSpan.name).toBe(`GET ${SSR_ERROR_PATH}`);
  });
});
