import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { SENTRY_ENVIRONMENT, URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER } from '@sentry/conventions/op';

test('instruments the Worker and its Durable Object from the `worker` option', async ({ baseURL }) => {
  const requestSpanPromise = waitForStreamedSpan(
    'cloudflare-alchemy',
    span => getSpanOp(span) === HTTP_SERVER && span.is_segment && span.attributes[URL_PATH]?.value === '/counter',
  );
  const durableObjectSpanPromise = waitForStreamedSpan(
    'cloudflare-alchemy',
    span => span.is_segment && span.name === 'increment',
  );

  const res = await fetch(`${baseURL}/counter`);
  expect(res.status).toBe(200);

  const [requestSpan, durableObjectSpan] = await Promise.all([requestSpanPromise, durableObjectSpanPromise]);

  expect(requestSpan.attributes[SENTRY_ENVIRONMENT]?.value).toBe('qa');
  // The trace crosses the `COUNTER` binding only when the option adds it to `rpcTracePropagationBindings`.
  expect(durableObjectSpan.trace_id).toBe(requestSpan.trace_id);
});
