import { expect, test } from '@playwright/test';
import { getRuntime, isServerSpanAt, waitForStreamedSpan } from '@sentry-internal/test-utils';

test('names the root span of an API route after its route', async ({ request }) => {
  test.skip(getRuntime() !== 'cloudflare', 'Only the Cloudflare variant sets up the SDK without a server config file');
  const spanPromise = waitForStreamedSpan('nuxt-4-tunnel', isServerSpanAt('/app/api/user/42'));

  await request.get('/app/api/user/42');
  const span = await spanPromise;

  expect(span.name).toBe('GET /api/user/:userId');
});
