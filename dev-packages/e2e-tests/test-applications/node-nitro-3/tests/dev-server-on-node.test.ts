import { expect, test } from '@playwright/test';
import { getRuntime } from '@sentry-internal/test-utils';

test.skip(
  process.env.TEST_ENV !== 'development' || getRuntime() !== 'deno',
  'Only for `nitro dev` in an app that uses `@sentry/deno`',
);

// `nitro dev` runs the app on Node, also when it is built for Deno. `Sentry.init()` from `@sentry/deno` needs the `Deno`
// global, so it would throw there, and Nitro would answer every request with a 500. `sentryNitro()` must leave it out.
test('an app with `@sentry/deno` serves requests in `nitro dev`, which runs on Node', async ({ request }) => {
  const response = await request.get('/api/test-static');

  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});
