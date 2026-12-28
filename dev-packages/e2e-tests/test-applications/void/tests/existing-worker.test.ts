import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER, RPC } from '@sentry/conventions/op';
import { APP_NAME, EXISTING_WORKER } from './constants';

test.skip(!EXISTING_WORKER, 'Only the build with `cloudflare.main` has this Worker');

// The app has no wrangler config and Void generates no entry. The Sentry plugin takes the entry and the Durable
// Object binding from the config that Void writes (`.void-wrangler.jsonc`).
test('sends an rpc span for a Durable Object call of an existing Worker', async ({ baseURL }) => {
  const requestSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span =>
      span.is_segment === true && getSpanOp(span) === HTTP_SERVER && span.attributes[URL_PATH]?.value === '/counter',
  );
  const rpcSpanPromise = waitForStreamedSpan(APP_NAME, span => getSpanOp(span) === RPC && span.name === 'increment');

  const response = await fetch(`${baseURL}/counter`);
  expect(response.status).toBe(200);

  const [requestSpan, rpcSpan] = await Promise.all([requestSpanPromise, rpcSpanPromise]);

  expect(rpcSpan.trace_id).toBe(requestSpan.trace_id);
});
