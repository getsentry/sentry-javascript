import type { Span } from '@sentry/core';
import { isObjectLike, debug, getActiveSpan, getRootSpan } from '@sentry/core';
import { setHttpServerSpanRouteAttribute } from '@sentry/server-utils';
import type { H3Event } from 'h3';

type MatchedRoute = { path?: string; route?: string };
type EventWithMatchedRoute = Pick<H3Event, 'context'> & Partial<Pick<H3Event, 'path' | '_path'>>;

function getMatchedRoutePath(event: EventWithMatchedRoute): string | undefined {
  const matchedRoute = (event.context as { matchedRoute?: MatchedRoute }).matchedRoute;
  // Nuxt 4 with h3 v1 uses `path`, Nuxt 5 with h3 v2 uses `route`
  return matchedRoute?.path ?? matchedRoute?.route;
}

const rootSpanRequests = new WeakMap<Span, object>();

function getActiveRootSpan(): Span | undefined {
  const activeSpan = getActiveSpan();
  return activeSpan && getRootSpan(activeSpan);
}

/**
 * Remembers the request that started the active root span.
 *
 * Nuxt and the app can make more requests in-process, for example for the error page or with `$fetch` to an API route.
 * These requests run in the same root span, and `updateRouteBeforeResponse` ignores them.
 *
 * The first request that reaches this hook counts as the one that started the root span. So this hook must run before
 * any hook that makes an in-process request.
 */
export function trackRootSpanRequest(event: object): void {
  const rootSpan = getActiveRootSpan();

  if (rootSpan && !rootSpanRequests.has(rootSpan)) {
    rootSpanRequests.set(rootSpan, event);
  }
}

type RouteRules = { proxy?: unknown };

/**
 * Is `true` when a `proxy` route rule answers the request.
 *
 * For a target in the same app, for example `{ proxy: '/api/**' }`, Nitro calls the target in-process. Only that
 * in-process request has a matched route, so it names the root span.
 */
function isProxiedByRouteRule(event: object): boolean {
  const { context } = event as { context?: { routeRules?: RouteRules; _nitro?: { routeRules?: RouteRules } } };
  // Nitro v3 stores the route rules of a request in `routeRules`, Nitro v2 in `_nitro.routeRules`.
  return !!(context?.routeRules ?? context?._nitro?.routeRules)?.proxy;
}

/**
 * Update the root span (transaction) name for routes with parameters based on the matched route.
 */
export function updateRouteBeforeResponse(event: EventWithMatchedRoute): void {
  if (!event.context.matchedRoute) {
    return;
  }

  const activeRootSpan = getActiveRootSpan();
  const rootSpanRequest = activeRootSpan && rootSpanRequests.get(activeRootSpan);
  if (rootSpanRequest && rootSpanRequest !== event && !isProxiedByRouteRule(rootSpanRequest)) {
    return;
  }

  const matchedRoutePath = getMatchedRoutePath(event);
  const requestPath = event.path ?? event._path;

  // If the matched route path is defined and differs from the event's path, it indicates a parametrized route
  // Example: Matched route is "/users/:id" and the event's path is "/users/123",
  if (matchedRoutePath && matchedRoutePath !== requestPath) {
    if (matchedRoutePath === '/**') {
      // If page is server-side rendered, the whole path gets transformed to `/**` (Example : `/users/123` becomes `/**` instead of `/users/:id`).
      return; // Skip if the matched route is a catch-all route (handled in `route-detector.server.ts`)
    }

    setHttpServerSpanRouteAttribute(matchedRoutePath);

    const activeSpan = getActiveSpan(); // In development mode, getActiveSpan() is always undefined
    if (!activeSpan) {
      return;
    }

    const rootSpan = getRootSpan(activeSpan);
    if (!rootSpan) {
      return;
    }

    const params = event.context?.params;

    if (isObjectLike(params)) {
      Object.entries(params).forEach(([key, value]) => {
        // Based on this convention: https://conventions.sentry.dev/attributes/url/#url-path-parameter-key
        rootSpan.setAttributes({
          [`url.path.parameter.${key}`]: String(value),
          [`params.${key}`]: String(value),
        });
      });
    }

    debug.log(`Updated transaction name for parametrized route: ${matchedRoutePath}`);
  }
}
