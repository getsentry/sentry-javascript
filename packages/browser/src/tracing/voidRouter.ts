import {
  addHistoryInstrumentationHandler,
  createUrlRouteProvider,
  getAbsoluteUrl,
  getRouteProvider,
  resolveRoute,
  setRouteProvider,
} from '@sentry/browser-utils';
import {
  PARAMS_KEY_BASE,
  SENTRY_ORIGIN,
  SENTRY_SEGMENT_NAME_SOURCE,
  URL_FULL,
  URL_PATH,
  URL_PATH_PARAMETER_KEY_BASE,
  URL_TEMPLATE,
} from '@sentry/conventions/attributes';
import type { Client, HandlerDataFetch, Integration, Span, SpanAttributes } from '@sentry/core';
import {
  addFetchInstrumentationHandler,
  defineIntegration,
  filterCollectedUrl,
  getCurrentScope,
  GLOBAL_OBJ,
  hasSpanStreamingEnabled,
  NAVIGATION_SPAN_NAME_FALLBACK,
  PAGELOAD_SPAN_NAME_FALLBACK,
  spanToJSON,
} from '@sentry/core';
import { WINDOW } from '../helpers';
import {
  browserTracingIntegration,
  startBrowserTracingNavigationSpan,
  startBrowserTracingPageLoadSpan,
} from './browserTracingIntegration';

/** The Sentry Vite plugin fills this in the client entry that Void generates (`createVoidRouterRule`). */
interface VoidClient {
  matchPage?(url: string): { pattern: string; params: Record<string, string> } | null;
  onPages?(): void;
}

interface TracedRoute {
  span: Span | undefined;
  url: URL;
  /** What the integration set on the span for `url`. */
  attributes: SpanAttributes;
}

interface Visit extends TracedRoute {
  /** The same for all requests of a visit, also after a redirect. */
  signal?: AbortSignal;
  /** Void adds no history entry for back and forward. */
  isTraversal?: boolean;
}

function getVoidClient(): VoidClient {
  const global = GLOBAL_OBJ as { __SENTRY_VOID__?: VoidClient };
  return (global.__SENTRY_VOID__ ??= {});
}

/** A navigation starts with the page data request, because the user can still cancel a `router.visit()` before it. */
function getPageRequest({ fetchData, headers }: HandlerDataFetch): { url: URL; isCurrentPage: boolean } | undefined {
  if (fetchData.method !== 'GET' || headers?.has('Purpose') || headers?.has('X-VoidPages-Followup')) {
    return undefined;
  }

  const { href, origin, pathname, search } = WINDOW.location;
  const url = new URL(fetchData.url, href);
  // Prerendered pages load their data from a file.
  const file = /^\/_void\/pages\/(.+)\.json$/.exec(url.pathname)?.[1];
  if (file) {
    url.pathname = file.replace(/(^|\/)index$/, '$1');
  } else if (!headers?.has('X-VoidPages')) {
    return undefined;
  }

  const isCurrentPage = url.pathname === pathname && (!!file || url.search === search);
  return url.origin === origin ? { url, isCurrentPage } : undefined;
}

function getSignal({ args }: HandlerDataFetch): AbortSignal | undefined {
  return (args[1] as RequestInit | undefined)?.signal ?? undefined;
}

function getRouteName(client: Client, url: URL, streamedFallback: string): string {
  return resolveRoute(url, client) || (hasSpanStreamingEnabled(client) ? streamedFallback : url.pathname);
}

function getRouteAttributes(client: Client, url: URL): SpanAttributes {
  const attributes: SpanAttributes = {
    [SENTRY_SEGMENT_NAME_SOURCE]: 'url',
    [URL_PATH]: url.pathname,
    [URL_FULL]: filterCollectedUrl(url.href, client),
  };

  const route = resolveRoute(url, client);
  if (route) {
    attributes[SENTRY_SEGMENT_NAME_SOURCE] = 'route';
    attributes[URL_TEMPLATE] = route;
    for (const [name, value] of Object.entries(getVoidClient().matchPage?.(url.href)?.params ?? {})) {
      attributes[`${URL_PATH_PARAMETER_KEY_BASE}.${name}`] = value;
      attributes[`${PARAMS_KEY_BASE}.${name}`] = value;
    }
  }
  return attributes;
}

function startNavigation(client: Client, url: URL): Visit {
  const attributes = getRouteAttributes(client, url);
  const span = startBrowserTracingNavigationSpan(
    client,
    {
      name: getRouteName(client, url, NAVIGATION_SPAN_NAME_FALLBACK),
      attributes: { ...attributes, [SENTRY_ORIGIN]: 'auto.navigation.void' },
    },
    { url: url.href },
  );
  return { span, url, attributes };
}

function updateVisit(client: Client, visit: Visit, url: URL): void {
  updateRoute(client, visit, getRouteName(client, url, NAVIGATION_SPAN_NAME_FALLBACK), url);
  getCurrentScope().setSDKProcessingMetadata({ normalizedRequest: { url: filterCollectedUrl(url.href, client) } });
}

function updateRoute(client: Client, route: TracedRoute, name: string, url: URL): void {
  getCurrentScope().setTransactionName(resolveRoute(url, client) || url.pathname);

  const { span, attributes: previous } = route;
  const next = getRouteAttributes(client, url);
  route.url = url;
  route.attributes = next;

  if (span) {
    // `beforeStartSpan` can change the name and the attributes, and its values stay.
    const current = spanToJSON(span).attributes;
    const keys = Object.keys({ ...previous, ...next }).filter(key => current[key] === previous[key]);
    if (keys.includes(SENTRY_SEGMENT_NAME_SOURCE)) {
      span.updateName(name);
    }
    span.setAttributes(Object.fromEntries(keys.map(key => [key, next[key]])));
  }
}

function isSamePage(a: URL | Location, b: URL | Location): boolean {
  return a.pathname === b.pathname && a.search === b.search;
}

/**
 * Traces pageloads and navigations in Void apps with Pages (`void` >=1.18 <2), with spans named after the page, for
 * example `/users/[id]`. Use it in place of `browserTracingIntegration`. The app must also have the Sentry Vite plugin,
 * for example from `@sentry/cloudflare/vite` or `@sentry/node/vite`.
 *
 * @example
 * ```ts
 * // pages/layout.tsx
 * if (typeof window !== 'undefined') {
 *   Sentry.init({
 *     dsn: '__DSN__',
 *     integrations: [Sentry.voidRouterBrowserTracingIntegration()],
 *     tracesSampleRate: 1.0,
 *   });
 * }
 * ```
 */
export const voidRouterBrowserTracingIntegration = defineIntegration(
  (options: Parameters<typeof browserTracingIntegration>[0] = {}): Integration => {
    const integration = browserTracingIntegration({
      ...options,
      instrumentPageLoad: false,
      instrumentNavigation: false,
    });
    const { instrumentPageLoad = true, instrumentNavigation = true } = options;

    let currentVisit: Visit | undefined;

    return {
      ...integration,
      beforeSetup(client) {
        if (!WINDOW.location || !instrumentNavigation) {
          return;
        }

        // Must run before the handler that creates the `http.client` span, so that it is a child of the navigation.
        addFetchInstrumentationHandler(data => {
          const signal = getSignal(data);
          const visit = signal && currentVisit?.signal === signal ? currentVisit : undefined;

          if (data.endTimestamp) {
            if (data.error && visit) {
              currentVisit = undefined;
            }
            return;
          }

          const request = getPageRequest(data);
          if (!request) {
            return;
          }

          if (visit) {
            updateVisit(client, visit, request.url);
          } else if (!request.isCurrentPage) {
            currentVisit = { ...startNavigation(client, request.url), signal };
          } else if (currentVisit?.isTraversal) {
            currentVisit.signal ??= signal;
          }
        });
      },
      afterAllSetup(client) {
        integration.afterAllSetup(client);

        if (!WINDOW.location) {
          return;
        }

        if (!getRouteProvider(client)) {
          setRouteProvider(
            createUrlRouteProvider(({ pathname, search }) => getVoidClient().matchPage?.(pathname + search)?.pattern),
            client,
          );
        }

        const pageloadUrl = new URL(WINDOW.location.href);

        if (instrumentPageLoad) {
          const attributes = getRouteAttributes(client, pageloadUrl);
          const span = startBrowserTracingPageLoadSpan(client, {
            name: getRouteName(client, pageloadUrl, PAGELOAD_SPAN_NAME_FALLBACK),
            attributes: { ...attributes, [SENTRY_ORIGIN]: 'auto.pageload.void' },
          });

          // In Vue apps, `Sentry.init()` can run before Void knows its pages.
          getVoidClient().onPages = () => {
            const name = getRouteName(client, pageloadUrl, PAGELOAD_SPAN_NAME_FALLBACK);
            updateRoute(client, { span, url: pageloadUrl, attributes }, name, pageloadUrl);
          };
        }

        if (instrumentNavigation) {
          addHistoryInstrumentationHandler(({ to, from }) => {
            const url = new URL(getAbsoluteUrl(to));
            const { location } = WINDOW;

            // On back and forward, the location has already changed.
            if (url.href === location.href) {
              if (from !== undefined || url.href !== pageloadUrl.href) {
                currentVisit = { ...startNavigation(client, url), isTraversal: true };
              }
              return;
            }

            const visit = currentVisit?.signal?.aborted ? undefined : currentVisit;
            const isVisitTarget = !!visit && isSamePage(url, visit.url);
            const isVisitOpen = !!visit && !visit.isTraversal && !isSamePage(visit.url, location);

            // The app changes the query of the current page while the next page loads.
            if (isVisitOpen && url.pathname === location.pathname && url.pathname !== visit.url.pathname) {
              return;
            }

            currentVisit = undefined;
            if (visit && (isVisitTarget || isVisitOpen)) {
              updateVisit(client, visit, url);
            } else {
              startNavigation(client, url);
            }
          });
        }
      },
    };
  },
);
