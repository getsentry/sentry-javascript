import { expect, test } from '@playwright/test';
import { getRuntime } from '@sentry-internal/test-utils';

test.skip(
  process.env.TEST_ENV !== 'development' || getRuntime() === 'node' || !!process.env.NITRO_DEV_RUNNER,
  'Needs a dev server on Node with an SDK for another runtime',
);

// `init()` of an SDK for another runtime throws on Node, and then Nitro answers every request with a 500.
test('serves requests when the dev server does not run on the runtime of the SDK', async ({ request }) => {
  const response = await request.get('/api/test-static');

  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});
