import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER } from '@sentry/conventions/op';
import { APP_NAME, RUNTIME } from './constants';

test('adds the trace of the request to the HTML of a page', async ({ baseURL }) => {
  const requestSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span => span.is_segment === true && getSpanOp(span) === HTTP_SERVER && span.attributes[URL_PATH]?.value === '/',
  );

  const html = await (await fetch(`${baseURL}/`)).text();

  const requestSpan = await requestSpanPromise;
  expect(html).toContain(`<meta name="sentry-trace" content="${requestSpan.trace_id}-${requestSpan.span_id}-1"/>`);
  expect(html).toContain(`<meta name="baggage" content="`);
});

test.describe('pages that many visitors get', () => {
  test.skip(RUNTIME !== 'cloudflare', 'Void caches pages only on Cloudflare');

  test('adds no trace to a page that Void caches', async ({ baseURL }) => {
    const response = await fetch(`${baseURL}/cached`);
    // Void sets this header only on a page that goes into its cache or comes from it.
    expect(response.headers.get('x-isr-cache')).not.toBeNull();

    const html = await response.text();
    expect(html).toContain('Cached page');
    expect(html).not.toContain('sentry-trace');
  });

  test('adds no trace to a page that Void renders in the build', async ({ baseURL }) => {
    const html = await (await fetch(`${baseURL}/static`)).text();

    expect(html).toContain('Static page');
    expect(html).not.toContain('sentry-trace');
  });
});
