import { expect, test } from '@playwright/test';
import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';
import { getSpanOp, waitForStreamedSpan, waitForStreamedSpans } from '@sentry-internal/test-utils';
import { isViteServer, NITRO_ONLY } from './isViteServer';

test.skip(isViteServer, NITRO_ONLY);

test('does not instrument the internal `$fetch` of a server-rendered page as its own request', async ({ request }) => {
  // One listener, so it gets every span that the proxy received before the barrier span.
  const spans: SerializedStreamedSpan[] = [];
  const barrierPromise = waitForStreamedSpans('nuxt-5', batch => {
    spans.push(...batch);
    return batch.some(span => span.is_segment && span.attributes['url.path']?.value === '/api/test-param/barrier');
  });

  const pageSpanPromise = waitForStreamedSpan(
    'nuxt-5',
    span => span.is_segment && span.attributes['url.path']?.value === '/internal-fetch',
  );

  const response = await request.get('/internal-fetch');
  expect(await response.text()).toContain('Param: internal!');
  // Each trace is sent in its own request, so without this wait the barrier span can overtake the page span.
  await pageSpanPromise;
  await request.get('/api/test-param/barrier');
  await barrierPromise;

  const pageServerSpans = spans.filter(
    span => getSpanOp(span) === 'http.server' && span.attributes['url.path']?.value === '/internal-fetch',
  );
  const internalFetchServerSpans = spans.filter(
    span => getSpanOp(span) === 'http.server' && span.attributes['url.path']?.value === '/api/test-param/internal',
  );

  expect(pageServerSpans).toHaveLength(1);
  expect(pageServerSpans[0]?.attributes['sentry.sdk.name']).toEqual({
    type: 'string',
    value: 'sentry.javascript.nuxt',
  });
  expect(internalFetchServerSpans).toHaveLength(0);
});
