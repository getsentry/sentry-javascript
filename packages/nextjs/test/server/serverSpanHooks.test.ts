import {
  HTTP_METHOD,
  HTTP_REQUEST_METHOD,
  HTTP_ROUTE,
  HTTP_TARGET,
  SENTRY_OP,
  SENTRY_ORIGIN,
  SENTRY_SEGMENT_NAME_SOURCE,
  URL_TEMPLATE,
} from '@sentry/conventions/attributes';
import { MIDDLEWARE } from '@sentry/conventions/op';
import type { Client } from '@sentry/core';
import { addChildSpanToSpan, GLOBAL_OBJ, SentrySpan, spanToStaticSpanJSON } from '@sentry/core';
import { afterEach, describe, expect, it } from 'vitest';
import { ATTR_NEXT_SPAN_NAME, ATTR_NEXT_SPAN_TYPE } from '../../src/common/nextSpanAttributes';
import { handleOnSpanStart } from '../../src/server/serverSpanHooks';

const client = { getOptions: () => ({}) } as unknown as Client;

const globalWithInjectedValues = GLOBAL_OBJ as typeof GLOBAL_OBJ & { _sentryRouteManifest?: string };

describe('handleOnSpanStart', () => {
  it('names the root span after the middleware when Next.js started the root span', () => {
    const middlewareSpan = new SentrySpan({
      sampled: true,
      name: 'middleware GET',
      attributes: { 'next.span_type': 'Middleware.execute', 'next.span_name': 'middleware GET' },
    });

    handleOnSpanStart(middlewareSpan, client);

    const { description, data } = spanToStaticSpanJSON(middlewareSpan);
    expect(description).toBe('middleware GET');
    expect(data).toEqual({
      [SENTRY_OP]: MIDDLEWARE,
      [SENTRY_ORIGIN]: 'auto',
      [ATTR_NEXT_SPAN_TYPE]: 'Middleware.execute',
      [ATTR_NEXT_SPAN_NAME]: 'middleware GET',
      [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
    });
  });

  describe('with a route manifest', () => {
    afterEach(() => {
      globalWithInjectedValues._sentryRouteManifest = undefined;
    });

    it('names the root span after the middleware and the route of the request', () => {
      globalWithInjectedValues._sentryRouteManifest = JSON.stringify({
        staticRoutes: [],
        dynamicRoutes: [{ path: '/users/:id', regex: '^/users/([^/]+)$', paramNames: ['id'] }],
      });
      const middlewareSpan = new SentrySpan({
        sampled: true,
        name: 'middleware GET',
        attributes: {
          'next.span_type': 'Middleware.execute',
          'next.span_name': 'middleware GET',
          [HTTP_TARGET]: '/users/123',
        },
      });

      handleOnSpanStart(middlewareSpan, client);

      const { description, data } = spanToStaticSpanJSON(middlewareSpan);
      expect(description).toBe('middleware GET /users/[id]');
      expect(data[SENTRY_SEGMENT_NAME_SOURCE]).toBe('route');
      expect(data[HTTP_ROUTE]).toBeUndefined();
      expect(data[URL_TEMPLATE]).toBe('/users/[id]');
    });

    it('names a root span that another SDK started after the middleware and the route of the request', () => {
      globalWithInjectedValues._sentryRouteManifest = JSON.stringify({
        staticRoutes: [],
        dynamicRoutes: [{ path: '/users/:id', regex: '^/users/([^/]+)$', paramNames: ['id'] }],
      });
      const rootSpan = new SentrySpan({ sampled: true, name: 'GET', attributes: { [HTTP_REQUEST_METHOD]: 'GET' } });
      const middlewareSpan = new SentrySpan({
        sampled: true,
        name: 'middleware GET',
        attributes: {
          'next.span_type': 'Middleware.execute',
          'next.span_name': 'middleware GET',
          [HTTP_TARGET]: '/users/123',
        },
      });
      addChildSpanToSpan(rootSpan, middlewareSpan);

      handleOnSpanStart(middlewareSpan, client);

      expect(spanToStaticSpanJSON(rootSpan).description).toBe('middleware GET /users/[id]');
    });

    it('names the Next.request root span after the route of the request when it starts', () => {
      globalWithInjectedValues._sentryRouteManifest = JSON.stringify({
        staticRoutes: [],
        dynamicRoutes: [{ path: '/users/:id', regex: '^/users/([^/]+)$', paramNames: ['id'] }],
      });
      const rootSpan = new SentrySpan({
        sampled: true,
        name: 'GET',
        attributes: {
          'next.span_type': 'Next.request',
          'next.span_name': 'GET',
          [HTTP_METHOD]: 'GET',
          [HTTP_TARGET]: '/users/123',
        },
      });

      handleOnSpanStart(rootSpan, client);

      const { description, data } = spanToStaticSpanJSON(rootSpan);
      expect(description).toBe('middleware GET /users/[id]');
      expect(data[SENTRY_SEGMENT_NAME_SOURCE]).toBe('route');
      expect(data[URL_TEMPLATE]).toBe('/users/[id]');
    });

    it('names the Next.request root span of a proxy run after the middleware and the route of the request', () => {
      globalWithInjectedValues._sentryRouteManifest = JSON.stringify({
        staticRoutes: [{ path: '/pricing' }],
        dynamicRoutes: [],
      });
      const rootSpan = new SentrySpan({
        sampled: true,
        name: 'GET',
        attributes: {
          'next.span_type': 'Next.request',
          'next.span_name': 'GET',
          [HTTP_METHOD]: 'GET',
          [HTTP_TARGET]: '/pricing',
        },
      });
      const middlewareSpan = new SentrySpan({
        sampled: true,
        name: 'middleware GET',
        attributes: {
          'next.span_type': 'Middleware.execute',
          'next.span_name': 'middleware GET',
          [HTTP_METHOD]: 'GET',
          [HTTP_TARGET]: '/pricing',
        },
      });
      addChildSpanToSpan(rootSpan, middlewareSpan);

      handleOnSpanStart(middlewareSpan, client);

      const root = spanToStaticSpanJSON(rootSpan);
      expect(root.description).toBe('middleware GET /pricing');
      expect(root.data[SENTRY_SEGMENT_NAME_SOURCE]).toBe('route');
      expect(root.data[HTTP_ROUTE]).toBeUndefined();
      expect(spanToStaticSpanJSON(middlewareSpan).data[SENTRY_OP]).toBe(MIDDLEWARE);
    });
  });

  it('does not rename the root span of a proxy run after a route span inside it', () => {
    const rootSpan = new SentrySpan({
      sampled: true,
      name: 'GET',
      attributes: { 'next.span_type': 'Next.request', [HTTP_REQUEST_METHOD]: 'GET' },
    });
    const middlewareSpan = new SentrySpan({
      sampled: true,
      name: 'middleware GET',
      attributes: { 'next.span_type': 'Middleware.execute', 'next.span_name': 'middleware GET' },
    });
    const routeSpan = new SentrySpan({ sampled: true, name: 'route', attributes: { 'next.route': '/api/endpoint' } });
    addChildSpanToSpan(rootSpan, middlewareSpan);
    addChildSpanToSpan(middlewareSpan, routeSpan);

    handleOnSpanStart(middlewareSpan, client);
    handleOnSpanStart(routeSpan, client);

    expect(spanToStaticSpanJSON(rootSpan).description).toBe('middleware GET');
  });

  it('names a root span that another SDK started after the middleware', () => {
    const rootSpan = new SentrySpan({ sampled: true, name: 'GET', attributes: { [HTTP_REQUEST_METHOD]: 'GET' } });
    const middlewareSpan = new SentrySpan({
      sampled: true,
      name: 'middleware GET',
      attributes: { 'next.span_type': 'Middleware.execute', 'next.span_name': 'middleware GET' },
    });
    addChildSpanToSpan(rootSpan, middlewareSpan);

    handleOnSpanStart(middlewareSpan, client);

    const root = spanToStaticSpanJSON(rootSpan);
    expect(root.description).toBe('middleware GET');
    expect(root.data).toEqual({
      [SENTRY_ORIGIN]: 'manual',
      [HTTP_REQUEST_METHOD]: 'GET',
      [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
    });
  });

  it('sets the middleware op on the middleware span when another SDK started the root span', () => {
    const rootSpan = new SentrySpan({ sampled: true, name: 'GET', attributes: { [HTTP_REQUEST_METHOD]: 'GET' } });
    const middlewareSpan = new SentrySpan({
      sampled: true,
      name: 'middleware GET',
      attributes: { 'next.span_type': 'Middleware.execute', 'next.span_name': 'middleware GET' },
    });
    addChildSpanToSpan(rootSpan, middlewareSpan);

    handleOnSpanStart(middlewareSpan, client);

    expect(spanToStaticSpanJSON(middlewareSpan).data[SENTRY_OP]).toBe(MIDDLEWARE);
  });

  it('names a root span that another SDK started after the route once a route span starts behind the middleware', () => {
    const rootSpan = new SentrySpan({ sampled: true, name: 'GET', attributes: { [HTTP_REQUEST_METHOD]: 'GET' } });
    const middlewareSpan = new SentrySpan({
      sampled: true,
      name: 'middleware GET',
      attributes: { 'next.span_type': 'Middleware.execute', 'next.span_name': 'middleware GET' },
    });
    const routeSpan = new SentrySpan({
      sampled: true,
      name: 'executing api route (app) /api/endpoint/route',
      attributes: { 'next.span_type': 'AppRouteRouteHandlers.runHandler', 'next.route': '/api/endpoint/route' },
    });
    addChildSpanToSpan(rootSpan, middlewareSpan);
    addChildSpanToSpan(rootSpan, routeSpan);

    handleOnSpanStart(middlewareSpan, client);
    handleOnSpanStart(routeSpan, client);

    const root = spanToStaticSpanJSON(rootSpan);
    expect(root.description).toBe('GET /api/endpoint');
    expect(root.data[HTTP_ROUTE]).toBe('/api/endpoint');
    expect(root.data[SENTRY_SEGMENT_NAME_SOURCE]).toBe('route');
  });

  it('keeps the middleware name of a root span that another SDK started when Next.js renders an error page', () => {
    const rootSpan = new SentrySpan({ sampled: true, name: 'GET', attributes: { [HTTP_REQUEST_METHOD]: 'GET' } });
    const middlewareSpan = new SentrySpan({
      sampled: true,
      name: 'middleware GET',
      attributes: { 'next.span_type': 'Middleware.execute', 'next.span_name': 'middleware GET' },
    });
    const errorPageSpan = new SentrySpan({
      sampled: true,
      name: 'resolve page components',
      attributes: { 'next.span_type': 'NextNodeServer.findPageComponents', 'next.route': '/500' },
    });
    addChildSpanToSpan(rootSpan, middlewareSpan);
    addChildSpanToSpan(rootSpan, errorPageSpan);

    handleOnSpanStart(middlewareSpan, client);
    handleOnSpanStart(errorPageSpan, client);

    const root = spanToStaticSpanJSON(rootSpan);
    expect(root.description).toBe('middleware GET');
    expect(root.data[HTTP_ROUTE]).toBeUndefined();
  });

  it('names a root span that another SDK started after an error page when no middleware ran', () => {
    const rootSpan = new SentrySpan({ sampled: true, name: 'GET', attributes: { [HTTP_REQUEST_METHOD]: 'GET' } });
    const errorPageSpan = new SentrySpan({
      sampled: true,
      name: 'resolve page components',
      attributes: { 'next.span_type': 'NextNodeServer.findPageComponents', 'next.route': '/500' },
    });
    addChildSpanToSpan(rootSpan, errorPageSpan);

    handleOnSpanStart(errorPageSpan, client);

    expect(spanToStaticSpanJSON(rootSpan).description).toBe('GET /500');
  });

  it('names a root span that another SDK started after the 404 page behind the middleware', () => {
    const rootSpan = new SentrySpan({ sampled: true, name: 'GET', attributes: { [HTTP_REQUEST_METHOD]: 'GET' } });
    const middlewareSpan = new SentrySpan({
      sampled: true,
      name: 'middleware GET',
      attributes: { 'next.span_type': 'Middleware.execute', 'next.span_name': 'middleware GET' },
    });
    const notFoundPageSpan = new SentrySpan({
      sampled: true,
      name: 'resolve page components',
      attributes: { 'next.span_type': 'NextNodeServer.findPageComponents', 'next.route': '/_not-found' },
    });
    addChildSpanToSpan(rootSpan, middlewareSpan);
    addChildSpanToSpan(rootSpan, notFoundPageSpan);

    handleOnSpanStart(middlewareSpan, client);
    handleOnSpanStart(notFoundPageSpan, client);

    const root = spanToStaticSpanJSON(rootSpan);
    expect(root.description).toBe('GET /_not-found');
    expect(root.data[HTTP_ROUTE]).toBe('/_not-found');
  });

  it('keeps the route of a root span that another SDK started when the middleware starts', () => {
    const rootSpan = new SentrySpan({
      sampled: true,
      name: 'GET /api/endpoint',
      attributes: { [HTTP_REQUEST_METHOD]: 'GET', [HTTP_ROUTE]: '/api/endpoint' },
    });
    const middlewareSpan = new SentrySpan({
      sampled: true,
      name: 'middleware GET',
      attributes: { 'next.span_type': 'Middleware.execute', 'next.span_name': 'middleware GET' },
    });
    addChildSpanToSpan(rootSpan, middlewareSpan);

    handleOnSpanStart(middlewareSpan, client);

    expect(spanToStaticSpanJSON(rootSpan).description).toBe('GET /api/endpoint');
  });
});
