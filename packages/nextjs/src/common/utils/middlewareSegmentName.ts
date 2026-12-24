import { HTTP_METHOD, HTTP_REQUEST_METHOD, HTTP_TARGET } from '@sentry/conventions/attributes';
import { stripUrlQueryAndFragment } from '@sentry/core';
import { ATTR_NEXT_SPAN_NAME } from '../nextSpanAttributes';
import { getBasePath, maybeParameterizeRoute, stripBasePath } from './parameterization';

/** Matches the name Next.js gives a proxy run, `middleware {METHOD}`, and captures the method. */
export const MIDDLEWARE_SPAN_NAME_REGEX = /^middleware (GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)/;
const MIDDLEWARE_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];
// e.g. `/:username`, `/:locale/:slug` or `/:slug*`
const DYNAMIC_SEGMENTS_ONLY_ROUTE_REGEX = /^(?:\/:[^/]+)+$/;
const FILE_EXTENSION_REGEX = /\.[^./]+$/;

export interface MiddlewareSegment {
  name: string;
  /**
   * The route of the route manifest that the request path matches, as Next.js writes routes. The proxy runs before
   * Next.js routes the request, so this is the route the request is expected to match, which goes in `url.template`.
   * `http.route` stays the route the server matched.
   */
  route?: string;
}

/**
 * Returns the segment of a proxy run: its name, `middleware {METHOD} {route}` when the request path matches a route of
 * the route manifest and `middleware {METHOD}` otherwise, and the matched route.
 *
 * The proxy runs before Next.js routes the request, so no span of the proxy carries the route. Without it, a trace that
 * starts at the proxy would be named after the proxy alone.
 *
 * Takes the attributes of the `Middleware.execute` span, or of the `Next.request` span that Next.js puts around it.
 */
export function getMiddlewareSegment(attributes: Record<string, unknown> | undefined): MiddlewareSegment | undefined {
  const method = getMiddlewareMethod(attributes);
  if (!method) {
    return undefined;
  }

  // oxlint-disable-next-line typescript/no-deprecated
  const target = attributes?.[HTTP_TARGET];
  // Next.js reports the path of a proxy run without the `basePath`.
  return getMiddlewareSegmentForPath(
    method,
    typeof target === 'string' ? withBasePath(stripUrlQueryAndFragment(target)) : undefined,
  );
}

/**
 * Returns the segment of a proxy run for `pathname`, including the `basePath`: its name, `middleware {METHOD} {route}`
 * when the path matches a route of the route manifest and `middleware {METHOD}` otherwise, and the matched route.
 */
export function getMiddlewareSegmentForPath(method: string, pathname: string | undefined): MiddlewareSegment {
  const path = pathname ? stripUrlQueryAndFragment(pathname) : undefined;
  const matchedRoute = path ? maybeParameterizeRoute(path) : undefined;
  // The routes of the manifest include the `basePath`, the route of the render segment does not.
  const route = matchedRoute ? stripBasePath(matchedRoute) : undefined;
  if (!path || !route || isLikelyPublicFile(path, route)) {
    return { name: `middleware ${method}` };
  }
  const nextRoute = toNextRouteFormat(route);
  return { name: `middleware ${method} ${nextRoute}`, route: nextRoute };
}

/**
 * Next.js serves `public/` files before dynamic routes, and the manifest does not list them, as there can be many. A
 * route made only of dynamic segments matches nearly every path, so a path that ends in a file extension is more likely
 * a file than a page of that route.
 */
function isLikelyPublicFile(path: string, route: string): boolean {
  return DYNAMIC_SEGMENTS_ONLY_ROUTE_REGEX.test(route) && FILE_EXTENSION_REGEX.test(path);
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
