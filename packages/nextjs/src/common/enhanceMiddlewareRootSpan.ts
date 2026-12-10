import { MIDDLEWARE } from '@sentry/conventions/op';
import {
  HTTP_METHOD,
  HTTP_REQUEST_METHOD,
  HTTP_TARGET,
  SENTRY_SEGMENT_NAME_SOURCE,
} from '@sentry/conventions/attributes';

import { stripUrlQueryAndFragment } from '@sentry/core';
import { ATTR_NEXT_SPAN_NAME, ATTR_NEXT_SPAN_TYPE } from './nextSpanAttributes';
import { getBasePath, maybeParameterizeRoute, stripBasePath } from './utils/parameterization';

export interface MutableMiddlewareRootSpan {
  attributes: Record<string, unknown>;
  getName(): string | undefined;
  setName(name: string): void;
  setOp(op: string): void;
}

/** Matches the name Next.js gives a proxy run, `middleware {METHOD}`, and captures the method. */
export const MIDDLEWARE_SPAN_NAME_REGEX = /^middleware (GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)/;
const MIDDLEWARE_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];
// e.g. `/:username`, `/:locale/:slug` or `/:slug*`
const DYNAMIC_SEGMENTS_ONLY_ROUTE_REGEX = /^(?:\/:[^/]+)+$/;
const FILE_EXTENSION_REGEX = /\.[^./]+$/;

/**
 * Returns the segment name of a proxy run: `middleware {METHOD} {route}` when the request path matches a route of the
 * route manifest, `middleware {METHOD}` otherwise.
 *
 * The proxy runs before Next.js routes the request, so no span of the proxy carries the route. Without it, a trace that
 * starts at the proxy would be named after the proxy alone.
 *
 * Takes the attributes of the `Middleware.execute` span, or of the `Next.request` span that Next.js puts around it.
 */
export function getMiddlewareSegmentName(attributes: Record<string, unknown> | undefined): string | undefined {
  const method = getMiddlewareMethod(attributes);
  if (!method) {
    return undefined;
  }

  // oxlint-disable-next-line typescript/no-deprecated
  const target = attributes?.[HTTP_TARGET];
  // Next.js reports the path of a proxy run without the `basePath`.
  return getMiddlewareSegmentNameForPath(
    method,
    typeof target === 'string' ? withBasePath(stripUrlQueryAndFragment(target)) : undefined,
  );
}

/**
 * Returns `middleware {METHOD} {route}` when `pathname`, including the `basePath`, matches a route of the route
 * manifest, `middleware {METHOD}` otherwise.
 */
export function getMiddlewareSegmentNameForPath(method: string, pathname: string | undefined): string {
  const path = pathname ? stripUrlQueryAndFragment(pathname) : undefined;
  const matchedRoute = path ? maybeParameterizeRoute(path) : undefined;
  // The routes of the manifest include the `basePath`, the route of the render segment does not.
  const route = matchedRoute ? stripBasePath(matchedRoute) : undefined;
  if (!path || !route || isLikelyPublicFile(path, route)) {
    return `middleware ${method}`;
  }
  return `middleware ${method} ${toNextRouteFormat(route)}`;
}

/**
 * Next.js serves `public/` files before dynamic routes, and the manifest does not list them, as there can be many. A
 * route made only of dynamic segments matches nearly every path, so a path that ends in a file extension is more likely
 * a file than a page of that route.
 */
function isLikelyPublicFile(path: string, route: string): boolean {
  return DYNAMIC_SEGMENTS_ONLY_ROUTE_REGEX.test(route) && FILE_EXTENSION_REGEX.test(path);
}

/**
 * Normalizes the transaction name and op for the root span of a Next.js proxy (middleware) run.
 *
 * The root span is `Middleware.execute`, or the `Next.request` span that Next.js 16.4.3+ inserts around it when it runs
 * the proxy separately from the render without an incoming trace (e.g. on Vercel).
 *
 * On the Edge runtime, middleware always runs in a detached sandbox, so `Middleware.execute` is the root span.
 * On the Node.js runtime, this is the case since vercel/next.js#95306, where in-process
 * middleware runs in a detached OTel context instead of inside the `BaseServer.handleRequest` span.
 *
 * Older Next.js versions append the full URL to the middleware span name (e.g. `middleware GET /foo?bar=1`),
 * producing high-cardinality transaction names. We collapse the name to `middleware {METHOD}` (plus the route, see
 * `getMiddlewareSegmentName`) when possible, and strip query/fragment otherwise.
 */
export function enhanceMiddlewareRootSpan(span: MutableMiddlewareRootSpan): void {
  const { attributes } = span;
  const spanType = attributes[ATTR_NEXT_SPAN_TYPE];

  if (spanType !== 'Middleware.execute' && spanType !== 'Next.request') {
    return;
  }

  span.setOp(MIDDLEWARE);

  const spanName = attributes[ATTR_NEXT_SPAN_NAME];
  if (typeof spanName !== 'string' || !spanName || !span.getName()) {
    return;
  }

  const segmentName = getMiddlewareSegmentName(attributes);
  if (segmentName) {
    span.setName(segmentName);
    attributes[SENTRY_SEGMENT_NAME_SOURCE] = 'route';
  } else if (spanType === 'Middleware.execute') {
    span.setName(stripUrlQueryAndFragment(spanName));
  }
}

function getMiddlewareMethod(attributes: Record<string, unknown> | undefined): string | undefined {
  const spanName = attributes?.[ATTR_NEXT_SPAN_NAME];
  const methodFromName = typeof spanName === 'string' ? spanName.match(MIDDLEWARE_SPAN_NAME_REGEX)?.[1] : undefined;
  if (methodFromName) {
    return methodFromName;
  }

  // `Next.request` is named after the method only.
  // oxlint-disable-next-line typescript/no-deprecated
  const method = attributes?.[HTTP_REQUEST_METHOD] ?? attributes?.[HTTP_METHOD];
  return typeof method === 'string' && MIDDLEWARE_METHODS.includes(method) ? method : undefined;
}

// The routes of the manifest include the `basePath`.
function withBasePath(pathname: string): string {
  const basePath = getBasePath();
  if (!basePath) {
    return pathname;
  }
  return pathname === '/' ? basePath : `${basePath}${pathname}`;
}

// The manifest writes dynamic segments like the client names navigations (`/users/:id`). The render segment of the
// same request is named like Next.js writes them (`/users/[id]`).
function toNextRouteFormat(route: string): string {
  return route
    .split('/')
    .map(segment => {
      if (!segment.startsWith(':')) {
        return segment;
      }
      if (segment.endsWith('*?')) {
        return `[[...${segment.slice(1, -2)}]]`;
      }
      if (segment.endsWith('*')) {
        return `[...${segment.slice(1, -1)}]`;
      }
      return `[${segment.slice(1)}]`;
    })
    .join('/');
}
