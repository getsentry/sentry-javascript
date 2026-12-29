import type { NitroH3Event, NitroRuntimeConfigLike } from './nitroTypes';

export const INTEGRATION_NAME = 'Nitro' as const;

interface H3HTTPError extends Error {
  status: number;
  cause?: unknown;
  unhandled?: boolean;
}

// Same check as h3's `HTTPError.isError`, so we don't depend on h3.
export function isH3HTTPError(error: unknown): error is H3HTTPError {
  return error instanceof Error && error.name === 'HTTPError' && (error as H3HTTPError).status > 99;
}

/**
 * Skips `HTTPError`s with a 3xx or 4xx status that the app throws.
 *
 * h3 wraps a thrown error that is not an `HTTPError`, copies its status and sets `unhandled: true`.
 * So a 401 from an upstream API is still sent.
 */
export function defaultShouldHandleError(error: unknown): boolean {
  return !(isH3HTTPError(error) && !error.unhandled && error.status >= 300 && error.status < 500);
}

/**
 * Extracts the parameterized route pattern from the h3 event context.
 */
export function getParameterizedRoute(event: Pick<NitroH3Event, 'context'>): string | undefined {
  const matchedRoute = event.context?.matchedRoute;
  if (!matchedRoute) {
    return undefined;
  }

  const routePath = matchedRoute.route;

  // Skip catch-all routes as they're not useful for transaction grouping
  if (!routePath || routePath === '/**') {
    return undefined;
  }

  return routePath;
}

/**
 * The parts of Nitro's route rules that Sentry reads. Nitro v3 stores the base of a `proxy` rule that ends with `/**`
 * in `base` (from `3.0.260903-beta`), Nitro v2 in `_proxyStripBase`.
 */
export interface NitroRouteRulesLike {
  proxy?: { base?: string; _proxyStripBase?: string };
  redirect?: unknown;
}

/**
 * Returns the key of the `proxy` route rule that answers a request, for example `/api/**`.
 *
 * Nitro does not keep the key of the rule that matched. The rule table of the runtime config gives a key that is the
 * URL path itself, and the proxy base gives a key that ends with `/**`. A key with a parameter that does not end with
 * `/**` is not found.
 */
export function getProxyRuleRoute(
  routeRules: NitroRouteRulesLike | undefined,
  path: string | undefined,
  runtimeConfig: NitroRuntimeConfigLike | undefined,
): string | undefined {
  const proxy = routeRules?.proxy;

  // Nitro runs a `redirect` rule before a `proxy` rule.
  if (!proxy || routeRules.redirect) {
    return undefined;
  }

  const baseURL = runtimeConfig?.app?.baseURL;
  const ruleTable = runtimeConfig?.nitro?.routeRules;
  // A rule key does not have the base URL of the app.
  const keyPath = path && (withoutBaseURL(path, baseURL) || '/');
  // Nitro also matches a rule when the URL has a slash at the end.
  const exactKey = keyPath && keyPath.length > 1 && keyPath.endsWith('/') ? keyPath.slice(0, -1) : keyPath;

  if (exactKey && ruleTable?.[exactKey]?.proxy) {
    return exactKey;
  }

  const base = proxy.base ?? proxy._proxyStripBase;

  if (base === undefined) {
    return undefined;
  }

  // Nitro v3 and Nuxt 4 (from 4.6.4) put the base URL in front of the proxy base.
  const route = `${withoutBaseURL(base, baseURL)}/**`;

  if (proxy.base !== undefined || ruleTable?.[route]) {
    return route;
  }

  return Object.keys(ruleTable ?? {}).find(key => {
    // Nuxt 4 (from 4.6.4) takes `_proxyStripBase` from the request URL, so its letter case can differ from the key.
    return key.toLowerCase() === route.toLowerCase();
  });
}

function withoutBaseURL(path: string, baseURL: string | undefined): string {
  const base = baseURL?.replace(/\/$/, '');

  return base && (path === base || path.startsWith(`${base}/`)) ? path.slice(base.length) : path;
}
