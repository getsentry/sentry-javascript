import {
  HTTP_METHOD,
  HTTP_RESPONSE_STATUS_CODE,
  HTTP_ROUTE,
  HTTP_STATUS_CODE,
  HTTP_TARGET,
  SENTRY_OP,
  SENTRY_SEGMENT_NAME_SOURCE,
  URL_TEMPLATE,
} from '@sentry/conventions/attributes';
import { MIDDLEWARE } from '@sentry/conventions/op';
import type { SpanAttributes } from '@sentry/core';
import { GLOBAL_OBJ as SENTRY_GLOBAL_OBJ } from '@sentry/core';
import { describe, expect, it } from 'vitest';
import { ATTR_NEXT_ROUTE, ATTR_NEXT_SPAN_NAME, ATTR_NEXT_SPAN_TYPE } from '../../src/common/nextSpanAttributes';
import { TRANSACTION_ATTR_SENTRY_ROUTE_BACKFILL } from '../../src/common/span-attributes-with-logic-attached';
import { enhanceHandleRequestRootSpan } from '../../src/server/enhanceHandleRequestRootSpan';

const GLOBAL_OBJ = SENTRY_GLOBAL_OBJ as typeof SENTRY_GLOBAL_OBJ & {
  _sentryRouteManifest?: string;
  _sentryBasePath?: string;
};

function makeSpan(attributes: SpanAttributes, name?: string) {
  let currentName = name;
  let op: string | undefined;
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
      setOp: (o: string) => {
        op = o;
      },
    },
    getName: () => currentName,
    getOp: () => op,
  };
}

describe('enhanceHandleRequestRootSpan', () => {
  it('does nothing for non-BaseServer.handleRequest spans', () => {
    const { span, getName, getOp } = makeSpan({ [ATTR_NEXT_SPAN_TYPE]: 'Render.getServerSideProps' }, 'GET /api/foo');
    enhanceHandleRequestRootSpan(span);
    expect(getName()).toBe('GET /api/foo');
    expect(getOp()).toBeUndefined();
    expect(span.attributes[SENTRY_OP]).toBeUndefined();
  });

  it('sets http.server op and source=route for parameterized routes', () => {
    const { span, getName, getOp } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [HTTP_METHOD]: 'GET',
        'next.route': '/api/users/[id]',
      },
      'GET /api/users/123',
    );
    enhanceHandleRequestRootSpan(span);

    expect(getOp()).toBe('http.server');
    expect(getName()).toBe('GET /api/users/[id]');
    expect(span.attributes[SENTRY_SEGMENT_NAME_SOURCE]).toBe('route');
    expect(span.attributes[ATTR_NEXT_ROUTE]).toBe('/api/users/[id]');
    expect(span.attributes[HTTP_ROUTE]).toBe('/api/users/[id]');
  });

  it('backfills http.response.status_code from the legacy http.status_code', () => {
    const { span } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [HTTP_METHOD]: 'GET',
        [HTTP_STATUS_CODE]: 200,
      },
      'GET /foo',
    );
    enhanceHandleRequestRootSpan(span);

    expect(span.attributes[HTTP_RESPONSE_STATUS_CODE]).toBe(200);
  });

  it('does not overwrite an existing http.response.status_code', () => {
    const { span } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [HTTP_METHOD]: 'GET',
        [HTTP_STATUS_CODE]: 200,
        [HTTP_RESPONSE_STATUS_CODE]: 500,
      },
      'GET /foo',
    );
    enhanceHandleRequestRootSpan(span);

    expect(span.attributes[HTTP_RESPONSE_STATUS_CODE]).toBe(500);
  });

  it('strips trailing /route from app router route handler routes', () => {
    const { span, getName } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [HTTP_METHOD]: 'POST',
        'next.route': '/api/widgets/route',
      },
      'POST /api/widgets/route',
    );

    enhanceHandleRequestRootSpan(span);

    expect(getName()).toBe('POST /api/widgets');
    expect(span.attributes[ATTR_NEXT_ROUTE]).toBe('/api/widgets');
    expect(span.attributes[HTTP_ROUTE]).toBe('/api/widgets');
  });

  it('strips URL query and fragment from the segment name', () => {
    const { span, getName } = makeSpan(
      { [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest' },
      'GET /search?q=foo#section',
    );

    enhanceHandleRequestRootSpan(span);

    expect(getName()).toBe('GET /search');
  });

  it('does not rename middleware-prefixed routes via the route attribute', () => {
    const { span, getName } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [HTTP_METHOD]: 'GET',
        'next.route': 'middleware GET',
      },
      'GET /foo',
    );

    enhanceHandleRequestRootSpan(span);

    expect(getName()).toBe('GET /foo');
  });

  it('uses the route backfill attribute when present', () => {
    const { span, getName } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [HTTP_METHOD]: 'GET',
        [TRANSACTION_ATTR_SENTRY_ROUTE_BACKFILL]: '/posts/[slug]',
      },
      'GET /posts/hello-world',
    );

    enhanceHandleRequestRootSpan(span);

    expect(getName()).toBe('GET /posts/[slug]');
    expect(span.attributes[HTTP_ROUTE]).toBe('/posts/[slug]');
    expect(span.attributes[SENTRY_SEGMENT_NAME_SOURCE]).toBe('route');
  });

  it('does not apply the backfill for the special GET /_app transaction', () => {
    const { span, getName } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [HTTP_METHOD]: 'GET',
        [TRANSACTION_ATTR_SENTRY_ROUTE_BACKFILL]: '/posts/[slug]',
      },
      'GET /_app',
    );

    enhanceHandleRequestRootSpan(span);

    expect(getName()).toBe('GET /_app');
  });

  it('names the middleware pass of a request after the middleware and the route of the request', () => {
    GLOBAL_OBJ._sentryRouteManifest = JSON.stringify({
      staticRoutes: [],
      dynamicRoutes: [{ path: '/docs/users/:id', regex: '^/docs/users/([^/]+)$', paramNames: ['id'] }],
    });
    GLOBAL_OBJ._sentryBasePath = '/docs';
    const { span, getName, getOp } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [ATTR_NEXT_SPAN_NAME]: 'middleware GET',
        [HTTP_METHOD]: 'GET',
        [HTTP_TARGET]: '/docs/users/123?tab=posts',
      },
      'middleware GET /users/[id]',
    );

    try {
      enhanceHandleRequestRootSpan(span);
    } finally {
      GLOBAL_OBJ._sentryRouteManifest = undefined;
      GLOBAL_OBJ._sentryBasePath = undefined;
    }

    expect(getName()).toBe('middleware GET /users/[id]');
    expect(getOp()).toBe(MIDDLEWARE);
    expect(span.attributes[SENTRY_SEGMENT_NAME_SOURCE]).toBe('route');
    expect(span.attributes[URL_TEMPLATE]).toBe('/users/[id]');
  });

  it('normalizes middleware span names and sets the `middleware` op and `route` source', () => {
    const { span, getName, getOp } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [ATTR_NEXT_SPAN_NAME]: 'middleware POST /api/protected',
      },
      'middleware POST /api/protected?token=abc',
    );

    enhanceHandleRequestRootSpan(span);

    expect(getName()).toBe('middleware POST');
    expect(getOp()).toBe(MIDDLEWARE);
    expect(span.attributes[SENTRY_SEGMENT_NAME_SOURCE]).toBe('route');
  });

  it('writes the middleware op into attributes when the adapter mirrors op writes (streamed shape)', () => {
    // Mirrors the `processSegmentSpan` adapter in src/server/index.ts where `setOp` writes back
    // into `attributes['sentry.op']` because that is the only op storage for streamed segment spans.
    const attributes: SpanAttributes = {
      [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
      [ATTR_NEXT_SPAN_NAME]: 'middleware GET /api',
    };
    let name: string | undefined = 'middleware GET /api';
    const span = {
      attributes,
      getAttributes: () => ({ ...attributes }),
      setAttribute: (key: string, value: SpanAttributes[string]) => {
        attributes[key] = value;
      },
      getName: () => name,
      setName: (n: string) => {
        name = n;
      },
      setOp: (op: string) => {
        attributes[SENTRY_OP] = op;
      },
    };

    enhanceHandleRequestRootSpan(span);

    expect(name).toBe('middleware GET');
    expect(attributes[SENTRY_OP]).toBe(MIDDLEWARE);
  });

  it('rewrites GET /_error using the http.target attribute', () => {
    const { span, getName } = makeSpan(
      {
        [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest',
        [HTTP_METHOD]: 'GET',
        [HTTP_TARGET]: '/api/broken',
      },
      'GET /_error',
    );

    enhanceHandleRequestRootSpan(span);

    expect(getName()).toBe('GET /api/broken');
  });
});
