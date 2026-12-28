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

interface Visit {
  span: Span | undefined;
  url: URL;
  /** Void uses one signal for all requests of a visit, for example when it follows a redirect. */
  signal: AbortSignal | undefined;
}

function getVoidClient(): VoidClient {
  const global = GLOBAL_OBJ as { __SENTRY_VOID__?: VoidClient };
  return (global.__SENTRY_VOID__ ??= {});
}

/**
 * The page that a request loads the data for, or `undefined` for all other requests.
 *
 * Void changes the history only after this data is there, so the request is the first sign of a navigation. A call of
 * `router.visit()` is not: the app can still ask the user to stay on the page.
 */
function getVisitUrl({ fetchData, headers }: HandlerDataFetch): URL | undefined {
  // Only prefetches and requests that follow another one have these headers.
  if (fetchData.method !== 'GET' || headers?.has('Purpose') || headers?.has('X-VoidPages-Followup')) {
    return undefined;
  }

  const { href, origin, pathname, search } = WINDOW.location;
  const url = new URL(fetchData.url, href);
  // The data of a prerendered page is in a file, which has no query.
  const file = /^\/_void\/pages\/(.+)\.json$/.exec(url.pathname)?.[1];
  if (file) {
    url.pathname = file.replace(/(^|\/)index$/, '$1');
  } else if (!headers?.has('X-VoidPages')) {
    return undefined;
  }

  // A refresh stays on the page. Back and forward change the location first, so the history handler sees them.
  const isCurrentPage = url.pathname === pathname && (!!file || url.search === search);
  return url.origin === origin && !isCurrentPage ? url : undefined;
}

function getSignal({ args }: HandlerDataFetch): AbortSignal | undefined {
  return (args[1] as RequestInit | undefined)?.signal ?? undefined;
}

function getRouteName(client: Client, url: URL, streamedFallback: string): string {
  // With span streaming, span names must have a low cardinality, so the URL is not a fallback.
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

function startNavigation(client: Client, url: URL): Span | undefined {
  return startBrowserTracingNavigationSpan(
    client,
    {
      name: getRouteName(client, url, NAVIGATION_SPAN_NAME_FALLBACK),
      attributes: { ...getRouteAttributes(client, url), [SENTRY_ORIGIN]: 'auto.navigation.void' },
    },
    { url: url.href },
  );
}

function updateVisit(client: Client, visit: Visit, url: URL): void {
  updateRoute(client, visit.span, getRouteName(client, url, NAVIGATION_SPAN_NAME_FALLBACK), url, visit.url);
  visit.url = url;
}

function updateRoute(client: Client, span: Span | undefined, name: string, url: URL, previousUrl: URL): void {
  getCurrentScope().setTransactionName(resolveRoute(url, client) || url.pathname);

  // Keep a name that the app set, for example in `beforeStartSpan`.
  if (span && spanToJSON(span).attributes[SENTRY_SEGMENT_NAME_SOURCE] !== 'custom') {
    const previousKeys = Object.keys(getRouteAttributes(client, previousUrl));
    span.updateName(name);
    span.setAttributes({
      ...Object.fromEntries(previousKeys.map(key => [key, undefined])),
      ...getRouteAttributes(client, url),
    });
  }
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

    // The navigation that waits for its history entry.
    let currentVisit: Visit | undefined;

    return {
      ...integration,
      beforeSetup(client) {
        if (!WINDOW.location || !instrumentNavigation) {
          return;
        }

        // Before the handler that creates the span of the request, so that the span is a child of the navigation.
        addFetchInstrumentationHandler(data => {
          const signal = getSignal(data);
          const visit = currentVisit?.signal === signal ? currentVisit : undefined;

          if (data.endTimestamp) {
            // A visit that fails, or that another visit replaces, gets no history entry.
            if (data.error && visit) {
              currentVisit = undefined;
            }
            return;
          }

          const url = getVisitUrl(data);
          // A URL that is not a page loads a new document.
          if (!url || !resolveRoute(url, client)) {
            return;
          }

          if (visit) {
            updateVisit(client, visit, url);
          } else {
            currentVisit = { span: startNavigation(client, url), url, signal };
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
          const span = startBrowserTracingPageLoadSpan(client, {
            name: getRouteName(client, pageloadUrl, PAGELOAD_SPAN_NAME_FALLBACK),
            attributes: { ...getRouteAttributes(client, pageloadUrl), [SENTRY_ORIGIN]: 'auto.pageload.void' },
          });

          // The `appSetup` file of a Vue app runs `Sentry.init()` before Void knows its pages.
          getVoidClient().onPages = () => {
            const name = getRouteName(client, pageloadUrl, PAGELOAD_SPAN_NAME_FALLBACK);
            updateRoute(client, span, name, pageloadUrl, pageloadUrl);
          };
        }

        if (instrumentNavigation) {
          addHistoryInstrumentationHandler(({ to, from }) => {
            const url = new URL(getAbsoluteUrl(to));
            const visit = currentVisit;
            currentVisit = undefined;

            // Back and forward have changed the location already. They end a visit that still waits for its data.
            if (visit && url.href !== WINDOW.location.href) {
              updateVisit(client, visit, url);
            } else if (from !== undefined || url.href !== pageloadUrl.href) {
              startNavigation(client, url);
            }
          });
        }
      },
    };
  },
);
