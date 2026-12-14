import { expect, test } from '@playwright/test';
import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';
import { getSpanOp, waitForStreamedSpans } from '@sentry-internal/test-utils';

test('does not instrument the internal `$fetch` of a server-rendered page as its own request', async ({ request }) => {
  // Span batches may arrive out of order; wait for both the page request and its barrier.
  const spans: SerializedStreamedSpan[] = [];
  const barrierPromise = waitForStreamedSpans('nuxt-5', batch => {
    spans.push(...batch);
    return (
      spans.some(span => span.is_segment && span.attributes['url.path']?.value === '/api/test-param/barrier') &&
      spans.some(span => getSpanOp(span) === 'http.server' && span.attributes['url.path']?.value === '/internal-fetch')
    );
  });

  const response = await request.get('/internal-fetch');
  expect(await response.text()).toContain('Param: internal!');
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
