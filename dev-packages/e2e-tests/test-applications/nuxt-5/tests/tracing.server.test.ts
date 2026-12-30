import { CODE_FUNCTION_NAME, ERROR_TYPE, HTTP_ROUTE, SENTRY_ORIGIN, URL_PATH } from '@sentry/conventions/attributes';
import { FUNCTION } from '@sentry/conventions/op';
import { expect, test } from '@playwright/test';
import {
  collectStreamedSpans,
  collectStreamedSpansUntilSegment,
  getSpanOp,
  waitForStreamedSpan,
  waitForStreamedSpans,
} from '@sentry-internal/test-utils';
import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';
import { IMPORT_SURFACES } from './importSurfaces';
import { isViteServer, NITRO_ONLY } from './isViteServer';
import { SERVER_ORIGIN } from './runtime';

const RENDER_ORIGIN = 'auto.function.nuxt.render';

test('sends a server root span on pageload', async ({ page }) => {
  const serverSpanPromise = waitForStreamedSpan('nuxt-5', span => {
    return span.is_segment && span.name.includes('GET /test-param/');
  });

  await page.goto('/test-param/1234');

  const serverSpan = await serverSpanPromise;

  expect(getSpanOp(serverSpan)).toBe('http.server');
  expect(serverSpan.attributes['sentry.origin']?.value).toBe(SERVER_ORIGIN);
});

test('sends a `renderPage` span for the page render as a child of the server root span', async ({ request }) => {
  const spansPromise = collectStreamedSpansUntilSegment(
    'nuxt-5',
    span => span.attributes[URL_PATH]?.value === '/test-param/render-span',
    span => span.name === 'renderPage',
  );

  await request.get('/test-param/render-span');

  const spans = await spansPromise;
  const rootSpan = spans.find(span => span.is_segment);
  const renderSpans = spans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === RENDER_ORIGIN);

  expect(renderSpans).toHaveLength(1);
  expect(renderSpans[0]?.name).toBe('renderPage');
  expect(renderSpans[0]?.status).toBe('ok');
  expect(renderSpans[0]?.parent_span_id).toBe(rootSpan?.span_id);
  expect(getSpanOp(renderSpans[0]!)).toBe(FUNCTION);
  expect(renderSpans[0]?.attributes[CODE_FUNCTION_NAME]).toEqual({ type: 'string', value: 'renderPage' });
  expect(renderSpans[0]?.attributes[HTTP_ROUTE]).toEqual({ type: 'string', value: '/test-param/:param()' });
});

test('keeps the ok status of the render span when a route middleware redirects', async ({ request }) => {
  const spansPromise = collectStreamedSpansUntilSegment(
    'nuxt-5',
    span => span.attributes[URL_PATH]?.value === '/redirect-in-route-middleware',
    span => span.name === 'renderPage',
  );

  const response = await request.get('/redirect-in-route-middleware', { maxRedirects: 0 });

  const renderSpan = (await spansPromise).find(span => span.name === 'renderPage');

  expect(response.status()).toBe(302);
  expect(renderSpan?.status).toBe('ok');
  expect(renderSpan?.attributes[ERROR_TYPE]).toBeUndefined();
  // The router is already at the target of the redirect, so the span has no route.
  expect(renderSpan?.attributes[HTTP_ROUTE]).toBeUndefined();
});

test('keeps the ok status of the render span when a page throws a 404 error', async ({ request }) => {
  const spansPromise = collectStreamedSpansUntilSegment(
    'nuxt-5',
    span => span.attributes[URL_PATH]?.value === '/not-found-error',
    span => span.name === 'renderPage',
  );

  const response = await request.get('/not-found-error');

  const renderSpan = (await spansPromise).find(span => span.name === 'renderPage');

  expect(response.status()).toBe(404);
  expect(renderSpan?.status).toBe('ok');
});

// Nitro responds with a 404 before it renders the app (`experimental.early404`), so only the error page renders.
// The Vite server has no early 404, so it renders the app before the error page.
test('sends the render spans of a URL that matches no page', async ({ request }) => {
  const expectedRenderSpans = isViteServer
    ? [
        { name: 'renderPage', status: 'ok' },
        { name: 'renderErrorPage', status: 'ok' },
      ]
    : [{ name: 'renderErrorPage', status: 'ok' }];

  const spansPromise = collectStreamedSpansUntilSegment(
    'nuxt-5',
    span => span.attributes[URL_PATH]?.value === '/no-page-for-this-url',
    span => span.name === 'renderErrorPage',
  );

  const response = await request.get('/no-page-for-this-url');

  const renderSpans = (await spansPromise).filter(span => span.attributes[SENTRY_ORIGIN]?.value === RENDER_ORIGIN);

  expect(response.status()).toBe(404);
  expect(renderSpans.map(({ name, status }) => ({ name, status }))).toEqual(expectedRenderSpans);
});

[
  { description: 'the index page', path: '/', name: 'GET /' },
  { description: 'a page without a parameter', path: '/fetch-server-routes', name: 'GET /fetch-server-routes' },
  {
    description: 'a page with parameters in the folder and the file name',
    path: '/nested/group-sentry/123',
    name: 'GET /nested/group-:name()/:id()',
  },
  { description: 'a catch-all page', path: '/catch-all/whatever/you/want', name: 'GET /catch-all/:path(.*)*' },
  { description: 'a page inside a parent page', path: '/account/42', name: 'GET /account/:id()' },
  {
    description: 'a page without a parameter next to a page with one',
    path: '/account/settings',
    name: 'GET /account/settings',
  },
  {
    description: 'a page that redirects in a route middleware',
    path: '/redirect-in-route-middleware',
    name: 'GET /redirect-in-route-middleware',
  },
  {
    description: 'a page with a plugin that throws',
    path: '/test-param/plugin-error',
    name: 'GET /test-param/:param()',
  },
  { description: 'a URL that matches no page', path: '/no-route-for-this-url', name: 'GET' },
].forEach(({ description, path, name }) => {
  test(`names the root span of ${description} \`${name}\``, async ({ request }) => {
    const rootSpanPromise = waitForStreamedSpan('nuxt-5', span => {
      return span.is_segment && span.attributes[URL_PATH]?.value === path;
    });

    await request.get(path, { maxRedirects: 0 });

    const rootSpan = await rootSpanPromise;

    expect(rootSpan.name).toBe(name);
  });
});

test('keeps a name that a plugin of the app sets on the root span of a page', async ({ request }) => {
  const rootSpanPromise = waitForStreamedSpan('nuxt-5', span => {
    return span.is_segment && span.attributes[URL_PATH]?.value === '/test-param/custom-root-span-name';
  });

  await request.get('/test-param/custom-root-span-name');

  const rootSpan = await rootSpanPromise;

  expect(rootSpan.name).toBe('custom root span name');
});

test('does not name the root span of a page after an API route that the page fetches', async ({ request }) => {
  test.skip(isViteServer, NITRO_ONLY);

  const rootSpanPromise = waitForStreamedSpan('nuxt-5', span => {
    return span.is_segment && span.attributes[URL_PATH]?.value === '/ssr-fetch-param/42';
  });

  const response = await request.get('/ssr-fetch-param/42');
  expect(await response.text()).toContain('UserId Param: 42!');

  const rootSpan = await rootSpanPromise;

  expect(rootSpan.name).toBe('GET /ssr-fetch-param/:id()');
  expect(Object.keys(rootSpan.attributes).filter(key => key.endsWith('.userId'))).toEqual([]);
});

test('does not name the root span of an API route after a page that the route renders', async ({ request }) => {
  test.skip(isViteServer, NITRO_ONLY);

  const rootSpanPromise = waitForStreamedSpan('nuxt-5', span => {
    return span.is_segment && span.attributes[URL_PATH]?.value === '/api/rendered-page';
  });

  const response = await request.get('/api/rendered-page');
  expect(await response.text()).toContain('The URL of this page also matches the pattern of its parametrized sibling.');

  const rootSpan = await rootSpanPromise;

  expect(rootSpan.name).toBe('GET');
});

test('names the root span of a failed API route after its route', async ({ request }) => {
  test.skip(isViteServer, NITRO_ONLY);

  const rootSpanPromise = waitForStreamedSpan('nuxt-5', span => {
    return span.is_segment && span.attributes[URL_PATH]?.value === '/api/param-error/1234';
  });

  const response = await request.get('/api/param-error/1234');
  expect(response.status()).toBe(500);

  const rootSpan = await rootSpanPromise;

  expect(rootSpan.name).toBe('GET /api/param-error/:param');
});

[
  // The ideal name has the parameter of the target route: `GET /proxy/nested/user/:userId`. The rule key has no
  // parameter name, and the target route (`/api/user/:userId`) belongs to a different request or to a different server.
  {
    description: 'a proxied request',
    path: '/proxy/nested/user/1234',
    status: 200,
    name: 'GET /proxy/nested/user/**',
  },
  {
    description: 'a proxied request with a rule for its exact URL',
    path: '/proxy/nested/user/exact',
    status: 200,
    name: 'GET /proxy/nested/user/exact',
  },
  {
    description: 'a proxied request with a parameter in its route rule',
    path: '/proxy/1234/and-more',
    status: 200,
    name: 'GET /proxy/:id/and-more',
  },
  {
    description: 'a proxied request with a route rule that has the target of another rule',
    path: '/proxy/alias/1234',
    status: 200,
    name: 'GET /proxy/alias/**',
  },
  {
    description: 'a proxied request with two route rules that match its URL',
    path: '/proxy/nested/user/admin/1234',
    status: 200,
    name: 'GET /proxy/nested/user/admin/**',
  },
  // Only Nitro v3 allows a method in a rule key.
  {
    description: 'a proxied request with a method in the key of its route rule',
    path: '/proxy/method/1234',
    status: 200,
    name: 'GET /proxy/method/**',
  },
  {
    description: 'a proxied request with a target that is down',
    path: '/proxy/nested/down/1234',
    status: 502,
    name: 'GET /proxy/nested/down/**',
  },
].forEach(({ description, path, status, name }) => {
  test(`names the root span of ${description} after its route rule \`${name}\``, async ({ request }) => {
    test.skip(isViteServer, NITRO_ONLY);

    const rootSpanPromise = waitForStreamedSpan('nuxt-5', span => {
      return span.is_segment && span.attributes[URL_PATH]?.value === path;
    });

    const response = await request.get(path);
    expect(response.status()).toBe(status);

    const rootSpan = await rootSpanPromise;

    expect(rootSpan.name).toBe(name);
  });
});

test('does not name the root span of a redirected request after a proxy route rule that also matches its URL', async ({
  request,
}) => {
  test.skip(isViteServer, NITRO_ONLY);

  const rootSpanPromise = waitForStreamedSpan('nuxt-5', span => {
    return span.is_segment && span.attributes[URL_PATH]?.value === '/proxy/nested/user/old';
  });

  const response = await request.get('/proxy/nested/user/old', { maxRedirects: 0 });
  expect(response.status()).toBe(307);

  const rootSpan = await rootSpanPromise;

  expect(rootSpan.name).toBe('GET');
});

test('does not name the root span of an API route after a route that a `request` hook fetches', async ({ request }) => {
  test.skip(isViteServer, NITRO_ONLY);

  const rootSpanPromise = waitForStreamedSpan('nuxt-5', span => {
    return span.is_segment && span.attributes[URL_PATH]?.value === '/api/user/request-hook-fetch';
  });

  const response = await request.get('/api/user/request-hook-fetch');
  expect(await response.text()).toBe('UserId Param: request-hook-fetch!');

  const rootSpan = await rootSpanPromise;

  expect(rootSpan.name).toBe('GET /api/user/:userId');
});

[
  // Nuxt build output that the HTTP integration does not ignore.
  '/_nuxt/builds/latest.json',
  '/_nuxt/entry.js.map',
  // File from `public/` that the HTTP integration does not ignore.
  '/humans.txt',
  // Common static file that the HTTP integration ignores.
  '/favicon.ico',
].forEach(path => {
  test(`does not send a server span for the file ${path}`, async ({ baseURL }) => {
    const segmentPaths = await getServerSegmentPathsUntilPage(`${baseURL}`, path);

    expect(segmentPaths).not.toContain(path);
  });
});

['/test-param/jane.doe', '/api/test-param/data.json', '/test-param/_nuxt/'].forEach(path => {
  test(`sends a server span for the route ${path}`, async ({ request }) => {
    const serverSpanPromise = waitForStreamedSpan('nuxt-5', span => {
      return span.is_segment && span.attributes['url.path']?.value === path;
    });

    await request.get(path);

    const serverSpan = await serverSpanPromise;

    expect(getSpanOp(serverSpan)).toBe('http.server');
  });
});

IMPORT_SURFACES.forEach(({ name, apiPrefix }) => {
  test(`captures server API calls made with Nitro $fetch (${name})`, async ({ page }) => {
    test.skip(isViteServer, NITRO_ONLY);

    // After the pageload span ended, the browser's `http.client` span is a segment with the same path.
    const isServerSegment = (span: SerializedStreamedSpan) =>
      span.is_segment &&
      getSpanOp(span) === 'http.server' &&
      span.attributes['url.path']?.value === `${apiPrefix}/nitro-fetch`;

    // The server-side http.client span can flush before its segment. Accumulate until both arrived.
    const spansPromise = collectStreamedSpans('nuxt-5', spans => {
      return (
        spans.some(isServerSegment) &&
        spans.some(
          span => getSpanOp(span) === 'http.client' && span.attributes['url.full']?.value === 'https://example.com/',
        )
      );
    });

    await page.goto(`/fetch-server-routes?apiPrefix=${apiPrefix}`);
    await page.getByText('Fetch Nitro $fetch', { exact: true }).click();

    const spans = await spansPromise;

    const serverSegmentSpan = spans.find(isServerSegment);
    const httpClientSpan = spans.find(
      span => getSpanOp(span) === 'http.client' && span.attributes['url.full']?.value === 'https://example.com/',
    );

    expect(serverSegmentSpan).toBeDefined();

    expect(httpClientSpan).toBeDefined();
    expect(httpClientSpan?.name).toBe('GET example.com');
    expect(httpClientSpan?.trace_id).toBe(serverSegmentSpan?.trace_id);
    expect(httpClientSpan?.parent_span_id).toBe(serverSegmentSpan?.span_id);
  });
});

/**
 * Requests `path`, then a page. Returns the `url.path` of each server segment up to the page's segment, which arrives
 * after any segment for `path`.
 */
async function getServerSegmentPathsUntilPage(baseURL: string, path: string): Promise<string[]> {
  const pagePath = `/test-param/after${path.replace(/\W+/g, '-')}`;
  const segmentPaths: string[] = [];
  const pageSegmentPromise = waitForStreamedSpans('nuxt-5', spans => {
    segmentPaths.push(...spans.filter(span => span.is_segment).map(span => `${span.attributes[URL_PATH]?.value}`));
    return segmentPaths.includes(pagePath);
  });

  await fetch(`${baseURL}${path}`);
  await fetch(`${baseURL}${pagePath}`);
  await pageSegmentPromise;

  return segmentPaths;
}
