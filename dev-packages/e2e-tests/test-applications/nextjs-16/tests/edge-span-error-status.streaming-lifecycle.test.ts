import { expect, test } from '@playwright/test';
import { getRuntime, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { isTurbopackDevMode } from './isDevMode';

test.skip(getRuntime() === 'cloudflare', 'OpenNext runs no edge runtime routes on Workers');

// The Edge SDK registers no global error handlers for span status, so the response status decides the root span status.
test('Does not set the error status on the root span of an edge request with an unhandled rejection', async ({
  request,
}) => {
  test.skip(
    isTurbopackDevMode,
    'With `experimental.sri`, the Next.js Turbopack dev server fails to run edge routes: it cannot find `subresource-integrity-manifest.js`',
  );

  const spanPromise = waitForStreamedSpan('nextjs-16', span => {
    return span.name === 'GET /route-handler/edge-unhandled-rejection' && span.is_segment;
  });

  const response = await request.get('/route-handler/edge-unhandled-rejection');
  expect(response.status()).toBe(200);

  const span = await spanPromise;

  expect(span.status).toBe('ok');
});
