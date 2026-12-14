import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER, RPC } from '@sentry/conventions/op';
import { APP_NAME, RUNTIME } from './constants';

test.skip(RUNTIME !== 'cloudflare', 'Void has Durable Objects only on Cloudflare');

// Void exports the class as `export const NativeCounterDurableObject = <definition>.class` in the entry it generates.
test('sends an rpc span for a Durable Object call in the trace of the request', async ({ baseURL }) => {
  const requestSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span =>
      span.is_segment === true &&
      getSpanOp(span) === HTTP_SERVER &&
      span.attributes[URL_PATH]?.value === '/api/native-counter',
  );
  const rpcSpanPromise = waitForStreamedSpan(APP_NAME, span => getSpanOp(span) === RPC && span.name === 'increment');

  const response = await fetch(`${baseURL}/api/native-counter`);
  expect(response.status).toBe(200);

  const [requestSpan, rpcSpan] = await Promise.all([requestSpanPromise, rpcSpanPromise]);

  expect(rpcSpan.trace_id).toBe(requestSpan.trace_id);
});
