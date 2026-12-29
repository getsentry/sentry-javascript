import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER } from '@sentry/conventions/op';
import { APP_NAME, RUNTIME } from './constants';

test('sends the trace of the request to the browser with a page', async ({ baseURL }) => {
  const requestSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span => span.is_segment === true && getSpanOp(span) === HTTP_SERVER && span.attributes[URL_PATH]?.value === '/',
  );

  const response = await fetch(`${baseURL}/`);

  const requestSpan = await requestSpanPromise;
  expect(response.headers.get('server-timing')).toMatch(
    new RegExp(`^sentry-trace;desc="${requestSpan.trace_id}-${requestSpan.span_id}-1", baggage;desc=".+"$`),
  );
});

test.describe('pages that many visitors get', () => {
  test.skip(RUNTIME !== 'cloudflare', 'Void caches pages only on Cloudflare');

  test('sends no trace with a page that Void caches', async ({ baseURL }) => {
    const response = await fetch(`${baseURL}/cached`);
    // Void sets this header only on a page that goes into its cache or comes from it.
    expect(response.headers.get('x-isr-cache')).not.toBeNull();

    expect(await response.text()).toContain('Cached page');
    expect(response.headers.get('server-timing')).toBeNull();
  });

  test('sends no trace with a page that Void renders in the build', async ({ baseURL }) => {
    const response = await fetch(`${baseURL}/static`);

    expect(await response.text()).toContain('Static page');
    expect(response.headers.get('server-timing')).toBeNull();
  });
});
