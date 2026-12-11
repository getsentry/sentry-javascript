import { expect, test } from '@playwright/test';
import { getRuntime, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { isTurbopackDevMode } from './isDevMode';

// Unhandled rejections don't change the span status on the server, on Node.js and on Edge alike. The response status
// decides the root span status.
test.describe('Root span status of a route handler with an unhandled rejection', () => {
  test('keeps the ok status on the Node.js runtime', async ({ request }) => {
    const spanPromise = waitForStreamedSpan('nextjs-16', span => {
      return span.name === 'GET /route-handler/node-unhandled-rejection' && span.is_segment;
    });

    const response = await request.get('/route-handler/node-unhandled-rejection');
    expect(response.status()).toBe(200);

    const span = await spanPromise;

    expect(span.status).toBe('ok');
  });

  test('keeps the ok status on the Edge runtime', async ({ request }) => {
    test.skip(getRuntime() === 'cloudflare', 'OpenNext runs no edge runtime routes on Workers');
    test.skip(
      isTurbopackDevMode,
      'With `experimental.sri`, the Next.js Turbopack dev server fails to run edge routes: it cannot find `subresource-integrity-manifest.js`',
    );

    // Turbopack builds don't wrap edge route handlers, so the handler runs in the root span Next.js starts for it
    const spanPromise = waitForStreamedSpan('nextjs-16', span => {
      return (
        span.is_segment &&
        (span.name === 'GET /route-handler/edge-unhandled-rejection' ||
          span.name === 'executing api route (app) /route-handler/edge-unhandled-rejection')
      );
    });

    const response = await request.get('/route-handler/edge-unhandled-rejection');
    expect(response.status()).toBe(200);

    const span = await spanPromise;

    expect(span.status).toBe('ok');
  });
});
