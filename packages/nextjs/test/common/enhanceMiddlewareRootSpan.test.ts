import { HTTP_METHOD, HTTP_TARGET, SENTRY_SEGMENT_NAME_SOURCE, URL_TEMPLATE } from '@sentry/conventions/attributes';
import { MIDDLEWARE } from '@sentry/conventions/op';
import type { SpanAttributes } from '@sentry/core';
import { GLOBAL_OBJ } from '@sentry/core';
import { afterEach, describe, expect, it } from 'vitest';
import { enhanceMiddlewareRootSpan } from '../../src/common/enhanceMiddlewareRootSpan';
import { ATTR_NEXT_SPAN_NAME, ATTR_NEXT_SPAN_TYPE } from '../../src/common/nextSpanAttributes';

function makeSpan(attributes: SpanAttributes, name?: string) {
  let currentName = name;
  let currentOp: string | undefined;
  return {
    span: {
      attributes,
      getAttributes: () => ({ ...attributes }),
      setAttribute: (key: string, value: SpanAttributes[string]) => {
        attributes[key] = value;
      },
      getName: () => currentName,
      setName: (n: string) => {
        currentName = n;
      },
      setOp: (op: string) => {
        currentOp = op;
      },
    },
    getName: () => currentName,
    getOp: () => currentOp,
    getSource: () => attributes[SENTRY_SEGMENT_NAME_SOURCE],
  };
}

const globalWithInjectedValues = GLOBAL_OBJ as typeof GLOBAL_OBJ & {
  _sentryRouteManifest?: string;
  _sentryBasePath?: string;
};

describe('enhanceMiddlewareRootSpan', () => {
  it('does nothing for spans that are not Middleware.execute', () => {
    const { span, getName, getOp, getSource } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest', [ATTR_NEXT_SPAN_NAME]: 'middleware GET /foo' },
      'GET /foo',
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe('GET /foo');
    expect(getOp()).toBeUndefined();
    expect(getSource()).toBeUndefined();
  });

  it('sets the op but keeps the name and source when next.span_name is missing', () => {
    const { span, getName, getOp, getSource } = makeSpan({ [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute' }, 'middleware');

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe(MIDDLEWARE);
    expect(getOp()).toBe(MIDDLEWARE);
    expect(getSource()).toBeUndefined();
  });

  it('sets the op but keeps the name when next.span_name is an empty string', () => {
    const { span, getName, getOp } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute', [ATTR_NEXT_SPAN_NAME]: '' },
      'middleware',
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe(MIDDLEWARE);
    expect(getOp()).toBe(MIDDLEWARE);
  });

  it('sets the op but keeps the name when next.span_name is not a string', () => {
    const { span, getName, getOp } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute', [ATTR_NEXT_SPAN_NAME]: 123 },
      'middleware',
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe(MIDDLEWARE);
    expect(getOp()).toBe(MIDDLEWARE);
  });

  it('sets the op but keeps the name when the current name is empty', () => {
    const { span, getName, getOp } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute', [ATTR_NEXT_SPAN_NAME]: 'middleware GET /foo' },
      undefined,
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBeUndefined();
    expect(getOp()).toBe(MIDDLEWARE);
  });

  it.each([
    ['middleware GET /foo', 'middleware GET'],
    ['middleware POST /api/protected?token=abc', 'middleware POST'],
    ['middleware DELETE /resources/[id]', 'middleware DELETE'],
    ['middleware HEAD /', 'middleware HEAD'],
  ])('collapses "%s" to "%s" and sets a route source', (spanName, expected) => {
    const { span, getName, getOp, getSource } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute', [ATTR_NEXT_SPAN_NAME]: spanName },
      spanName,
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe(expected);
    expect(getOp()).toBe(MIDDLEWARE);
    expect(getSource()).toBe('route');
  });

  it('overrides a url source with route when collapsing an edge middleware name', () => {
    const { span, getName, getSource } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute',
        [ATTR_NEXT_SPAN_NAME]: 'middleware GET /foo',
        [SENTRY_SEGMENT_NAME_SOURCE]: 'url',
      },
      'middleware GET /foo',
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe('middleware GET');
    expect(getSource()).toBe('route');
  });

  it('normalizes the plain "middleware {METHOD}" name emitted for Node.js middleware', () => {
    // Node.js middleware roots come pre-mangled by HTTP span inference (e.g. `GET middleware GET`),
    // while `next.span_name` holds the original `middleware GET`.
    const { span, getName, getOp } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute', [ATTR_NEXT_SPAN_NAME]: 'middleware GET' },
      'GET middleware GET',
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe('middleware GET');
    expect(getOp()).toBe(MIDDLEWARE);
  });

  it('strips query and fragment from non-method-prefixed middleware names', () => {
    const { span, getName } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute', [ATTR_NEXT_SPAN_NAME]: '/api/foo?token=abc#section' },
      '/api/foo?token=abc#section',
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe('/api/foo');
  });

  it('does not collapse names that do not match the middleware-method prefix', () => {
    // CONNECT and TRACE are not in the regex - they fall through to query/fragment stripping
    const { span, getName } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute', [ATTR_NEXT_SPAN_NAME]: 'middleware CONNECT /foo?bar=1' },
      'middleware CONNECT /foo?bar=1',
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe('middleware CONNECT /foo');
  });

  it('sets the op and names the Next.request root span of a proxy run after its method', () => {
    const { span, getName, getOp, getSource } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'Next.request', [ATTR_NEXT_SPAN_NAME]: 'GET', [HTTP_METHOD]: 'GET' },
      'GET',
    );

    enhanceMiddlewareRootSpan(span);

    expect(getName()).toBe('middleware GET');
    expect(getOp()).toBe(MIDDLEWARE);
    expect(getSource()).toBe('route');
  });

  describe('with a route manifest', () => {
    afterEach(() => {
      globalWithInjectedValues._sentryRouteManifest = undefined;
      globalWithInjectedValues._sentryBasePath = undefined;
    });

    function injectManifest(): void {
      globalWithInjectedValues._sentryRouteManifest = JSON.stringify({
        staticRoutes: [{ path: '/' }, { path: '/pricing' }, { path: '/docs/pricing' }],
        dynamicRoutes: [
          { path: '/users/:id', regex: '^/users/([^/]+)$', paramNames: ['id'] },
          { path: '/blog/:slug*', regex: '^/blog/(.+)$', paramNames: ['slug'] },
          { path: '/shop/:path*?', regex: '^/shop(?:/(.*))?$', paramNames: ['path'] },
        ],
      });
    }

    it.each([
      ['/', 'middleware GET /'],
      ['/pricing', 'middleware GET /pricing'],
      ['/pricing/', 'middleware GET /pricing'],
      ['/users/123', 'middleware GET /users/[id]'],
      ['/users/123?tab=posts', 'middleware GET /users/[id]'],
      ['/blog/2026/hello', 'middleware GET /blog/[...slug]'],
      ['/shop', 'middleware GET /shop/[[...path]]'],
      ['/api/endpoint', 'middleware GET'],
    ])('names a proxy run for "%s" "%s"', (target, expected) => {
      injectManifest();
      const { span, getName, getSource } = makeSpan(
        { [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute', [ATTR_NEXT_SPAN_NAME]: 'middleware GET', [HTTP_TARGET]: target },
        'middleware GET',
      );

      enhanceMiddlewareRootSpan(span);

      expect(getName()).toBe(expected);
      expect(getSource()).toBe('route');
    });

    const localeManifest = {
      staticRoutes: [{ path: '/about', isPagesRoute: true }],
      dynamicRoutes: [
        {
          path: '/:locale/:slug',
          regex: '^/([^/]+)/([^/]+)$',
          paramNames: ['locale', 'slug'],
          hasOptionalPrefix: true,
        },
        { path: '/blog/:slug', regex: '^/blog/([^/]+)$', paramNames: ['slug'] },
      ],
    };
    const catchAllManifest = {
      staticRoutes: [{ path: '/api/hello', isPagesRoute: true }],
      dynamicRoutes: [{ path: '/:slug*', regex: '^/(.+)$', paramNames: ['slug'] }],
    };
    const usernameManifest = {
      staticRoutes: [],
      dynamicRoutes: [{ path: '/:username', regex: '^/([^/]+)$', paramNames: ['username'] }],
    };

    it.each([
      ['/en/hello', 'middleware GET /[locale]/[slug]', localeManifest],
      ['/hello', 'middleware GET /[locale]/[slug]', localeManifest],
      ['/about', 'middleware GET /about', localeManifest],
      ['/blog/hello', 'middleware GET /blog/[slug]', localeManifest],
      ['/blog/jane.doe', 'middleware GET /blog/[slug]', localeManifest],
      ['/en/logo.png', 'middleware GET', localeManifest],
      ['/logo.png', 'middleware GET', localeManifest],
      ['/docs/intro', 'middleware GET /[...slug]', catchAllManifest],
      ['/api/hello', 'middleware GET /api/hello', catchAllManifest],
      ['/robots.txt', 'middleware GET', catchAllManifest],
      ['/jane', 'middleware GET /[username]', usernameManifest],
      ['/jane.doe', 'middleware GET', usernameManifest],
      ['/favicon.ico?v=2', 'middleware GET', usernameManifest],
    ])('names a proxy run for "%s" "%s" like Next.js resolves it', (target, expected, manifest) => {
      globalWithInjectedValues._sentryRouteManifest = JSON.stringify(manifest);
      const { span, getName } = makeSpan(
        { [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute', [ATTR_NEXT_SPAN_NAME]: 'middleware GET', [HTTP_TARGET]: target },
        'middleware GET',
      );

      enhanceMiddlewareRootSpan(span);

      expect(getName()).toBe(expected);
      expect(span.attributes[URL_TEMPLATE]).toBe(expected.replace(/^middleware GET ?/, '') || undefined);
    });

    it('names the Next.request root span of a proxy run after its method and route', () => {
      injectManifest();
      const { span, getName, getOp, getSource } = makeSpan(
        {
          [ATTR_NEXT_SPAN_TYPE]: 'Next.request',
          [ATTR_NEXT_SPAN_NAME]: 'GET',
          [HTTP_METHOD]: 'GET',
          [HTTP_TARGET]: '/users/123',
        },
        'GET',
      );

      enhanceMiddlewareRootSpan(span);

      expect(getName()).toBe('middleware GET /users/[id]');
      expect(getOp()).toBe(MIDDLEWARE);
      expect(getSource()).toBe('route');
    });

    it('matches the path of the request with the base path, but names the route without it', () => {
      injectManifest();
      globalWithInjectedValues._sentryBasePath = '/docs';
      const { span, getName } = makeSpan(
        {
          [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute',
          [ATTR_NEXT_SPAN_NAME]: 'middleware GET',
          [HTTP_TARGET]: '/pricing',
        },
        'middleware GET',
      );

      enhanceMiddlewareRootSpan(span);

      expect(getName()).toBe('middleware GET /pricing');
    });
  });
});
