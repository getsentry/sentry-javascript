import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { SENTRY_ORIGIN, URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER, RPC } from '@sentry/conventions/op';
import { APP_NAME, RUNTIME } from './constants';

test.skip(RUNTIME !== 'cloudflare', 'Void has named Worker exports only on Cloudflare');

// The entry that Void generates re-exports `worker.exports.ts` with `export * from "..."`.
test('sends an rpc span for a call to a named Worker export in the trace of the request', async ({ baseURL }) => {
  const requestSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span =>
      span.is_segment === true &&
      getSpanOp(span) === HTTP_SERVER &&
      span.attributes[URL_PATH]?.value === '/api/greeting',
  );
  const rpcSpanPromise = waitForStreamedSpan(APP_NAME, span => getSpanOp(span) === RPC && span.name === 'hello');

  const response = await fetch(`${baseURL}/api/greeting`);
  expect(response.status).toBe(200);

  const [requestSpan, rpcSpan] = await Promise.all([requestSpanPromise, rpcSpanPromise]);

  expect(rpcSpan.attributes[SENTRY_ORIGIN]?.value).toBe('auto.faas.cloudflare.worker_entrypoint');
  expect(rpcSpan.trace_id).toBe(requestSpan.trace_id);
});
