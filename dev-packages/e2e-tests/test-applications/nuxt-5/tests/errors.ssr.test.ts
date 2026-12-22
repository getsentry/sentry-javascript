import { HTTP_RESPONSE_STATUS_CODE, HTTP_ROUTE, SENTRY_ORIGIN, URL_PATH } from '@sentry/conventions/attributes';
import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, test } from '@playwright/test';
import {
  collectStreamedSpansUntilSegment,
  waitForEnvelopeItem,
  waitForError,
  waitForStreamedSpan,
} from '@sentry-internal/test-utils';
import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';
import { isViteServer } from './isViteServer';

type EnvelopeItem = Parameters<Parameters<typeof waitForEnvelopeItem>[1]>[0];
type SentryErrorEvent = Awaited<ReturnType<typeof waitForError>>;

const SSR_ERROR_PATH = '/ssr-error';
const SSR_ERROR_MESSAGE = 'Nuxt 5 SSR error';
// The Vite server has no Nitro error hook, so an app plugin reports the error.
const ERROR_MECHANISM = isViteServer ? 'auto.function.nuxt.render' : 'auto.function.nuxt.nitro';

function getErrorEvents([header, payload]: EnvelopeItem): SentryErrorEvent[] {
  return header.type === 'event' ? [payload as SentryErrorEvent] : [];
}

function getStreamedSpans([header, payload]: EnvelopeItem): SerializedStreamedSpan[] {
  return header.type === 'span' ? (payload as { items: SerializedStreamedSpan[] }).items : [];
}

function hasErrorMessage(errorEvent: SentryErrorEvent, message: string): boolean {
  return !!errorEvent.exception?.values?.some(value => value.value?.startsWith(message));
}

function waitForRootSpan(path: string) {
  return waitForStreamedSpan('nuxt-5', span => !!span.is_segment && span.attributes[URL_PATH]?.value === path);
}

/** Requests `url` and returns the error events that arrive until the SDK is done with that request. */
async function collectErrorsDuringRequest(request: APIRequestContext, url: string): Promise<SentryErrorEvent[]> {
  // The root span of this second request arrives after every event of the first one. The path is unique, because tests
  // run in parallel.
  const barrierPath = `/test-param/${randomUUID()}`;
  const receivedErrors: SentryErrorEvent[] = [];
  const barrierPromise = waitForEnvelopeItem('nuxt-5', envelopeItem => {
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

  test('reports the error as unhandled, with the original error as its cause', async ({ request }) => {
    const errorPromise = waitForError('nuxt-5', errorEvent => hasErrorMessage(errorEvent, SSR_ERROR_MESSAGE));

    await request.get(SSR_ERROR_PATH);

    const errorEvent = await errorPromise;

    expect(errorEvent.transaction).toBe(`GET ${SSR_ERROR_PATH}`);
    expect(errorEvent.exception?.values?.map(value => value.mechanism)).toEqual([
      { handled: true, type: 'chained', exception_id: 1, parent_id: 0, source: 'cause' },
      { handled: false, type: ERROR_MECHANISM, exception_id: 0 },
    ]);
  });

  test('captures a 4xx error that the app does not throw on purpose', async ({ request }) => {
    const errorPromise = waitForError('nuxt-5', errorEvent => hasErrorMessage(errorEvent, 'Nuxt 5 upstream 401'));

    const response = await request.get('/ssr-upstream-401');
    const errorEvent = await errorPromise;

    expect(response.status()).toBe(401);
    expect(errorEvent.transaction).toBe('GET /ssr-upstream-401');
  });

  test('does not capture the 404 of a URL that matches no page', async ({ request }) => {
    const receivedErrors = await collectErrorsDuringRequest(request, '/products/unknown');

    expect(receivedErrors.filter(errorEvent => errorEvent.request?.url?.endsWith('/products/unknown'))).toEqual([]);
  });

  test('marks the root span as errored', async ({ request }) => {
    const rootSpanPromise = waitForRootSpan(SSR_ERROR_PATH);

    await request.get(SSR_ERROR_PATH);

    const rootSpan = await rootSpanPromise;

    expect(rootSpan.status).toBe('error');
    expect(rootSpan.attributes[HTTP_RESPONSE_STATUS_CODE]).toEqual({ type: 'integer', value: 500 });
  });

  test('sends a span for the failed render and a `renderErrorPage` span for the render of the error page', async ({
    request,
  }) => {
    const spansPromise = collectStreamedSpansUntilSegment(
      'nuxt-5',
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
    test.fail(true, 'Known bug: a page without a parameter gets no route, so the name of its root span is `GET`');

    const rootSpanPromise = waitForRootSpan(SSR_ERROR_PATH);

    await request.get(SSR_ERROR_PATH);

    const rootSpan = await rootSpanPromise;

    expect(rootSpan.name).toBe(`GET ${SSR_ERROR_PATH}`);
  });

  test('names the root span of a page with a parameter after the page route', async ({ request }) => {
    const rootSpanPromise = waitForRootSpan('/ssr-error-param/42');

    await request.get('/ssr-error-param/42');

    const rootSpan = await rootSpanPromise;

    expect(rootSpan.name).toBe('GET /ssr-error-param/:id()');
    expect(rootSpan.attributes[HTTP_ROUTE]).toEqual({ type: 'string', value: '/ssr-error-param/:id()' });
  });
});
