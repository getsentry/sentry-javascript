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

/** The parts of Nitro's route rules that Sentry reads. */
export interface NitroRouteRulesLike {
  proxy?: { to?: string };
  redirect?: unknown;
}

/**
 * Returns the key of the `proxy` route rule that answers a request, for example `/api/**`. Use it to name the request
 * after the rule.
 *
 * Returns `undefined` when no `proxy` rule answers the request, or when the rule is not known for sure.
 */
export function getProxyRuleRoute(
  routeRules: NitroRouteRulesLike | undefined,
  path: string | undefined,
  runtimeConfig: NitroRuntimeConfigLike | undefined,
): string | undefined {
  const proxy = routeRules?.proxy;

  // Nitro runs a `redirect` rule before a `proxy` rule.
  if (!proxy?.to || routeRules?.redirect) {
    return undefined;
  }

  const ruleTable = runtimeConfig?.nitro?.routeRules ?? {};
  const routes = Object.keys(ruleTable)
    // Nitro merges all rules that match a URL into one object without their keys. The proxy target always comes from
    // the rule that answers.
    .filter(key => ruleTable[key]?.proxy?.to === proxy.to)
    // Nitro v3 allows a method in front of the path of a key, for example `POST /api/**`.
    .map(key => key.replace(/^[A-Za-z]+ (?=\/)/, ''));
  const uniqueRoutes = [...new Set(routes)];

  if (uniqueRoutes.length < 2) {
    return uniqueRoutes[0];
  }

  // A rule key does not have the base URL of the app.
  const decodedPath = decodePath(withoutBaseURL(path ?? '', runtimeConfig?.app?.baseURL));

  // The server resolves `.` and `..` segments before it matches a rule. No guess for such a path.
  if (/\/\.{1,2}(?:\/|$)/.test(decodedPath)) {
    return undefined;
  }

  const pathSegments = toSegments(decodedPath);

  // Of the rules that match the URL path, the most specific one answers.
  return uniqueRoutes
    .filter(route => matchesPath(toSegments(route), pathSegments))
    .sort((a, b) => (toSpecificity(a) < toSpecificity(b) ? -1 : 1))[0];
}

/** Decodes a URL path as the server does before it matches a route rule. */
function decodePath(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

/** Splits a path without regard to letter case and to a slash at the end, as Nuxt matches route rules by default. */
function toSegments(path: string): string[] {
  return path.toLowerCase().replace(/\/$/, '').split('/');
}

function matchesPath(routeSegments: string[], pathSegments: string[]): boolean {
  const hasWildcard = !!routeSegments[routeSegments.length - 1]?.startsWith('**');
  const fixedSegments = hasWildcard ? routeSegments.slice(0, -1) : routeSegments;

  return (
    (hasWildcard ? pathSegments.length >= fixedSegments.length : pathSegments.length === fixedSegments.length) &&
    // A segment that starts with `:` or `*` is a parameter.
    fixedSegments.every((segment, index) => segment === pathSegments[index] || /^[:*]/.test(segment))
  );
}

/**
 * Returns a text that sorts rule keys as Nitro ranks them, most specific first. The first segment that differs
 * decides: fixed text comes before a parameter, and a parameter before `**`.
 */
function toSpecificity(route: string): string {
  return toSegments(route)
    .map(segment => {
      if (segment.startsWith('**')) {
        return 2;
      }

      return /^[:*]/.test(segment) ? 1 : 0;
    })
    .join('');
}

function withoutBaseURL(path: string, baseURL: string | undefined): string {
  const base = baseURL?.replace(/\/$/, '');

  return base && (path === base || path.startsWith(`${base}/`)) ? path.slice(base.length) : path;
}
