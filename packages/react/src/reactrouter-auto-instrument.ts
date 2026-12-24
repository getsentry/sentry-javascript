import {
  SENTRY_OP,
  SENTRY_ORIGIN,
  SENTRY_SEGMENT_NAME_SOURCE,
  URL_FULL,
  URL_PATH,
  URL_TEMPLATE,
} from '@sentry/conventions/attributes';
import { PAGELOAD } from '@sentry/conventions/op';
import type { Span } from '@sentry/core';
import { getCurrentScope, spanToJSON } from '@sentry/core';
import * as React from 'react';
import { getActiveRootSpan } from './reactrouter-compat-utils/utils';
import type { CreateRoutesFromChildren, Location, MatchRoutes, RouteMatch, RouteObject, UseLocation } from './types';

/** The React Router exports that the wrappers of `Routes` and `useRoutes` need. */
export interface AutoInstrumentRoutesOptions {
  matchRoutes: MatchRoutes;
  useHref: (to: string) => string;
  useLocation: UseLocation;
  UNSAFE_RouteContext: React.Context<{ matches: RouteMatch[] }>;
}

interface DataRouter {
  state: { initialized: boolean; location: Location; matches: RouteMatch[] };
  createHref(to: string): string;
  subscribe(callback: () => void): unknown;
}

type DataRouterOptions = { basename?: string; patchRoutesOnNavigation?: unknown };

// The types of React Router differ between its versions, so the wrappers
// keep the type of what they wrap.
// oxlint-disable-next-line typescript/no-explicit-any
type AnyFunction = (...args: any[]) => any;

function getSegments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

function joinPaths(...paths: string[]): string {
  return `/${getSegments(paths.join('/')).join('/')}`;
}

/** Encodes a path as the browser does, and drops a query and a fragment. */
function normalizePath(path: string): string {
  return joinPaths(new URL(`http://a/${path}`).pathname);
}

function withoutWildcard(path: string): string {
  return path.replace(/\/\*?$/, '');
}

function getTemplate(matches: RouteMatch[]): string {
  let template = '';
  for (const { route } of matches) {
    if (route.path) {
      const parent = withoutWildcard(template);
      // The path of a child route may repeat the path of its parent.
      template = joinPaths(`${route.path}/`.startsWith(`${parent}/`) ? '' : parent, route.path);
    }
  }
  return template;
}

/**
 * The attributes of a span that `browserTracingIntegration()` started. A
 * React Router integration names its own spans, so those do not count.
 */
function getUnnamedAttributes(span: Span | undefined): ReturnType<typeof spanToJSON>['attributes'] | undefined {
  const attributes = span && spanToJSON(span).attributes;
  return attributes &&
    /^auto\.(pageload|navigation)\.browser/.test(`${attributes[SENTRY_ORIGIN]}`) &&
    attributes[SENTRY_SEGMENT_NAME_SOURCE] !== 'custom'
    ? attributes
    : undefined;
}

function renameSpan(span: Span, name: string): void {
  span.updateName(name);
  span.setAttribute(SENTRY_SEGMENT_NAME_SOURCE, 'route');
  getCurrentScope().setTransactionName(name);
}

/**
 * Names the active page load or navigation span by route, if it belongs to
 * `path`. A span can outlive its location, for example in a redirect.
 */
function nameSpanOfPath(path: string, isHashRouter: boolean, getRoute: () => string | null | undefined): void {
  const span = getActiveRootSpan();
  const attributes = getUnnamedAttributes(span);
  if (!span || !attributes) {
    return;
  }

  // A descendant `<Routes>` can replace the wildcard of its parent route.
  const currentRoute = attributes[URL_TEMPLATE] as string | undefined;
  if (currentRoute && !currentRoute.endsWith('*')) {
    return;
  }

  const spanPath = isHashRouter ? `${attributes[URL_FULL]}`.split('#')[1] || '' : `${attributes[URL_PATH]}`;
  if (normalizePath(spanPath) !== normalizePath(path)) {
    return;
  }

  const route = getRoute();
  if (route && (!currentRoute || !route.endsWith('*') || route.length > currentRoute.length)) {
    renameSpan(span, route);
    span.setAttribute(URL_TEMPLATE, route);
  }
}

function getDataRouterRoute({ state }: DataRouter, options: DataRouterOptions | undefined): string | undefined {
  const { initialized, location, matches } = state;
  // `patchRoutesOnNavigation` can add a better match until then.
  if (!initialized && options?.patchRoutesOnNavigation) {
    return undefined;
  }

  // For an unknown URL, React Router matches the root route only.
  const basename = options?.basename || '';
  const lastMatch = matches[matches.length - 1];
  return lastMatch &&
    getSegments(joinPaths(basename, lastMatch.pathname)).length === getSegments(location.pathname).length
    ? joinPaths(basename, getTemplate(matches))
    : undefined;
}

/**
 * The Sentry bundler plugins wrap `createBrowserRouter` and `createHashRouter` of React Router with this function
 * (`autoInstrument.reactRouter`). It names the page load and navigation spans of `browserTracingIntegration()` by
 * route and starts no spans.
 *
 * To instrument a router by hand, use `wrapCreateBrowserRouter` with a React Router browser tracing integration.
 */
export function autoInstrumentCreateBrowserRouter<T extends AnyFunction>(createRouter: T): T {
  return ((routes: RouteObject[], options?: DataRouterOptions): DataRouter => {
    const router: DataRouter = createRouter(routes, options);
    const isHashRouter = router.createHref('/').includes('#');
    const nameSpan = (): void =>
      nameSpanOfPath(router.state.location.pathname, isHashRouter, () => getDataRouterRoute(router, options));

    nameSpan();
    router.subscribe(nameSpan);
    return router;
  }) as T;
}

/**
 * The Sentry bundler plugins wrap `createMemoryRouter` of React Router with this function
 * (`autoInstrument.reactRouter`). It names the page load span of `browserTracingIntegration()` by the first route.
 * Later navigations have no span, because they do not change the URL.
 *
 * To instrument a router by hand, use `wrapCreateMemoryRouter` with a React Router browser tracing integration.
 */
export function autoInstrumentCreateMemoryRouter<T extends AnyFunction>(createRouter: T): T {
  return ((routes: RouteObject[], options?: DataRouterOptions): DataRouter => {
    const router: DataRouter = createRouter(routes, options);
    const span = getActiveRootSpan();
    const attributes = getUnnamedAttributes(span);
    if (span && attributes?.[SENTRY_OP] === PAGELOAD && attributes[SENTRY_SEGMENT_NAME_SOURCE] === 'url') {
      const route = getDataRouterRoute(router, options);
      // The route is not a template of the URL. Without `url.template`, a
      // router that does use the URL can still name the span.
      if (route) {
        renameSpan(span, route);
      }
    }
    return router;
  }) as T;
}

// This runs while rendering rather than in an effect. React may commit a
// navigation only after a lazy component loaded, when the span has ended.
function useSpanName(
  getRoutes: () => RouteObject[],
  locationArg: Partial<Location> | string | undefined,
  { matchRoutes, useHref, useLocation, UNSAFE_RouteContext }: AutoInstrumentRoutesOptions,
): void {
  const currentLocation = useLocation();
  const rootHref = useHref('/');
  const parentMatches = React.useContext(UNSAFE_RouteContext).matches;

  const pathname =
    (typeof locationArg === 'string' ? locationArg.split(/[?#]/)[0] : (locationArg || currentLocation).pathname) || '/';
  const [path, hashPath] = rootHref.split('#') as [string, string | undefined];
  const basename = hashPath ?? path;

  nameSpanOfPath(joinPaths(basename, pathname), hashPath !== undefined, () => {
    const parentBase = parentMatches[parentMatches.length - 1]?.pathnameBase || '';
    const remainingSegments = getSegments(pathname).slice(getSegments(parentBase).length);
    const matches: RouteMatch[] | null = matchRoutes(getRoutes(), { pathname: joinPaths(...remainingSegments) });
    return matches && joinPaths(basename, withoutWildcard(getTemplate(parentMatches)), getTemplate(matches));
  });
}

/**
 * The Sentry bundler plugins wrap `Routes` of React Router with this function (`autoInstrument.reactRouter`). It names
 * the page load and navigation spans of `browserTracingIntegration()` by route and starts no spans.
 *
 * To instrument `Routes` by hand, use `wrapReactRouterRouting` with a React Router browser tracing integration.
 */
export function autoInstrumentRoutes<T extends AnyFunction>(
  Routes: T,
  options: AutoInstrumentRoutesOptions & { createRoutesFromChildren: CreateRoutesFromChildren },
): T {
  return function SentryRoutes(props: Parameters<T>[0]) {
    useSpanName(() => options.createRoutesFromChildren(props.children), props.location, options);
    return React.createElement(Routes, props);
  } as T;
}

/**
 * The Sentry bundler plugins wrap `useRoutes` of React Router with this function (`autoInstrument.reactRouter`). It
 * names the page load and navigation spans of `browserTracingIntegration()` by route and starts no spans.
 *
 * To instrument `useRoutes` by hand, use `wrapUseRoutes` with a React Router browser tracing integration.
 */
export function autoInstrumentUseRoutes<T extends AnyFunction>(useRoutes: T, options: AutoInstrumentRoutesOptions): T {
  return ((routes: RouteObject[], location?: Partial<Location> | string) => {
    useSpanName(() => routes, location, options);
    return useRoutes(routes, location);
  }) as T;
}
