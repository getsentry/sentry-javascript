import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, getSpanOp, waitForError } from '@sentry-internal/test-utils';
import { SENTRY_ENVIRONMENT, SENTRY_ORIGIN, SENTRY_SEGMENT_ID, URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER, MIDDLEWARE } from '@sentry/conventions/op';
import { APP_NAME, RUNTIME } from './constants';

const HTTP_SERVER_ORIGIN = {
  node: 'auto.http.http_server',
  bun: 'auto.http.bun.serve',
  deno: 'auto.http.deno',
  cloudflare: 'auto.http.cloudflare',
}[RUNTIME];

test('sends a request span with middleware spans for a Void route', async ({ baseURL }) => {
  const spansPromise = collectStreamedSpansUntilSegment(
    APP_NAME,
    segment => getSpanOp(segment) === HTTP_SERVER && segment.attributes[URL_PATH]?.value === '/api/users/42',
  );

  const response = await fetch(`${baseURL}/api/users/42`);
  expect(response.status).toBe(200);

  const spans = await spansPromise;
  const segment = spans.find(span => span.is_segment && getSpanOp(span) === HTTP_SERVER)!;

  // On Node.js, Bun and Deno, Void passes each request from an outer Hono app with only a wildcard route to the app that
  // has the routes.
  expect(segment.name).toBe('GET /api/users/:id');
  expect(segment.attributes[SENTRY_ORIGIN]?.value).toBe(HTTP_SERVER_ORIGIN);
  // Only the options file of the runtime (`instrument.*`) sets this environment.
  expect(segment.attributes[SENTRY_ENVIRONMENT]?.value).toBe('qa');

  // Void's own middleware gets no span. The span of `middleware/01.pass.ts` has the name of the file. Void calls a
  // directory middleware (`routes/**/_middleware.ts`) from the route handler, and its span has the path of the file.
  // The two directory middleware files export the same function.
  expect(
    spans
      .filter(
        span =>
          getSpanOp(span) === MIDDLEWARE &&
          span.attributes[SENTRY_ORIGIN]?.value === 'auto.middleware.hono' &&
          span.attributes[SENTRY_SEGMENT_ID]?.value === segment.span_id,
      )
      .map(span => span.name)
      .sort(),
  ).toEqual(['01.pass', 'routes/api/_middleware', 'routes/api/users/_middleware']);
});

test('captures an error that a Void route throws', async ({ baseURL }) => {
  const errorPromise = waitForError(APP_NAME, event => event.exception?.values?.[0]?.value === 'Void route error');

  const response = await fetch(`${baseURL}/api/error`);
  expect(response.status).toBe(500);

  const errorEvent = await errorPromise;

  expect(errorEvent.exception?.values?.[0]?.mechanism).toEqual({
    handled: false,
    type: 'auto.http.hono.context_error',
  });
  expect(errorEvent.transaction).toBe('GET /api/error');
});
