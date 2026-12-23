import type { Span } from '@sentry/core';
import { isObjectLike, debug, getActiveSpan, getRootSpan, stripUrlQueryAndFragment } from '@sentry/core';
import { setHttpServerSpanRouteAttribute } from '@sentry/server-utils';
import type { H3Event } from 'h3';
import { getEventRequestInfo } from '../utils';

type MatchedRoute = { path?: string; route?: string };
type EventWithMatchedRoute = Pick<H3Event, 'context'> & Partial<Pick<H3Event, 'path' | '_path'>>;

function getMatchedRoutePath(event: EventWithMatchedRoute): string | undefined {
  const matchedRoute = (event.context as { matchedRoute?: MatchedRoute }).matchedRoute;
  // Nuxt 4 with h3 v1 uses `path`, Nuxt 5 with h3 v2 uses `route`
  return matchedRoute?.path ?? matchedRoute?.route;
}

// `object`, because the event type of the Nitro v3 `request` hook has no `context`.
function getRequestContext(event: object | undefined): Record<string, unknown> | undefined {
  return event && 'context' in event && isObjectLike(event.context) ? event.context : undefined;
}

const rootSpanRequests = new WeakMap<Span, object>();
const resentRequests = new WeakSet<object>();

/**
 * With `experimental.runtimeBaseURL`, Nuxt removes the app base URL from the URL of a request and sends the request
 * again in-process. Only this second request reaches the routes of the app.
 *
 * @internal Exported only for testing
 */
export function isResentWithoutBaseURL(
  firstPath: string | undefined,
  path: string | undefined,
  appBaseURL: string | undefined,
): boolean {
  const base = appBaseURL?.replace(/\/$/, '');

  if (!base || !firstPath || !path) {
    return false;
  }

  // Without the query string: it is not always the same in the two requests, for example for `/shop?`.
  const firstPathname = stripUrlQueryAndFragment(firstPath);
  const pathname = stripUrlQueryAndFragment(path);

  return firstPathname === `${base}${pathname}` || (firstPathname === base && pathname === '/');
}

function markAsInternalRequest(event: object): void {
  // On the context and not on the event: for a cached route, Nitro copies the event and shares only the context.
  const context = getRequestContext(event);

  if (context) {
    context._sentryInternalRequest = true;
  }
}

/**
 * Marks each request that runs in the active root span but did not start it.
 *
 * Nuxt and the app can make more requests in-process, for example for the error page or with `$fetch` to an API route.
 * These requests run in the same root span, and they must not name it.
 *
 * The first request that reaches this hook counts as the one that started the root span. So this hook must run before
 * any hook that makes an in-process request.
 */
export function trackRootSpanRequest(event: object, appBaseURL?: string): void {
  const activeSpan = getActiveSpan();
  const rootSpan = activeSpan && getRootSpan(activeSpan);

  if (!rootSpan) {
    return;
  }

  const rootSpanRequest = rootSpanRequests.get(rootSpan);

  if (!rootSpanRequest) {
    rootSpanRequests.set(rootSpan, event);
    return;
  }

  if (rootSpanRequest === event) {
    return;
  }

  // Only one time for each root span: a later request can have the same path by chance.
  if (
    !resentRequests.has(rootSpanRequest) &&
    isResentWithoutBaseURL(getEventRequestInfo(rootSpanRequest).path, getEventRequestInfo(event).path, appBaseURL)
  ) {
    rootSpanRequests.set(rootSpan, event);
    resentRequests.add(event);
    markAsInternalRequest(rootSpanRequest);
    return;
  }

  markAsInternalRequest(event);
}

/** Is `true` for an in-process request that must not name the root span. */
export function isInternalRequest(event: object | undefined): boolean {
  return getRequestContext(event)?._sentryInternalRequest === true;
}

// Nitro v3 stores the base of the rule in `base`, Nitro v2 in `_proxyStripBase`.
type ProxyRouteRule = { base?: string; _proxyStripBase?: string };
type RouteRules = { proxy?: ProxyRouteRule };

/**
 * Returns the route of the `proxy` route rule that answers the request, for example `/api/**`.
 *
 * Nitro stores the base only for a rule that ends with `/**`. A request that another proxy rule answers gets no route.
 */
function getProxyRuleRoute(event: EventWithMatchedRoute): string | undefined {
  const context = event.context as { routeRules?: RouteRules; _nitro?: { routeRules?: RouteRules } };
  // Nitro v3 stores the route rules of a request in `routeRules`, Nitro v2 in `_nitro.routeRules`.
  const proxy = (context.routeRules ?? context._nitro?.routeRules)?.proxy;
  const base = proxy?.base ?? proxy?._proxyStripBase;

  return base === undefined ? undefined : `${base}/**`;
}

/**
 * Update the root span (transaction) name for routes with parameters based on the matched route.
 */
export function updateRouteBeforeResponse(event: EventWithMatchedRoute): void {
  if (isInternalRequest(event)) {
    return;
  }

  // First, because the proxy answers the request also when a route matches its URL.
  const proxyRuleRoute = getProxyRuleRoute(event);
  if (proxyRuleRoute) {
    setHttpServerSpanRouteAttribute(proxyRuleRoute);
    return;
  }

  if (!event.context.matchedRoute) {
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
