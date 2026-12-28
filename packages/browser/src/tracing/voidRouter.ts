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
import type { Client, Integration, Span, SpanAttributes } from '@sentry/core';
import {
  defineIntegration,
  filterCollectedUrl,
  fill,
  GLOBAL_OBJ,
  handleCallbackErrors,
  hasSpanStreamingEnabled,
  NAVIGATION_SPAN_NAME_FALLBACK,
  PAGELOAD_SPAN_NAME_FALLBACK,
} from '@sentry/core';
import { WINDOW } from '../helpers';
import {
  browserTracingIntegration,
  startBrowserTracingNavigationSpan,
  startBrowserTracingPageLoadSpan,
} from './browserTracingIntegration';

interface VisitOptions {
  method?: string;
  shallow?: boolean;
}

interface VoidRouter {
  visit(target: unknown, options?: VisitOptions): Promise<unknown>;
}

/** The Sentry Vite plugin writes this into the client entry that Void generates (`createVoidRouterRule`). */
interface VoidClient {
  matchPage?(url: string): { pattern: string; params: Record<string, string> } | null;
  toUrlString?(target: unknown): string;
  router?: VoidRouter;
  onRouter?(router: VoidRouter): void;
}

function getVoidClient(): VoidClient {
  const global = GLOBAL_OBJ as { __SENTRY_VOID__?: VoidClient };
  return (global.__SENTRY_VOID__ ??= {});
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

/** The URL that a visit goes to, or `undefined` when the visit does not load another page. */
function getVisitUrl(target: unknown, { method = 'GET', shallow }: VisitOptions = {}): URL | undefined {
  // The result of a form decides where it goes, so the history handler starts the navigation then.
  if (shallow || method.toUpperCase() !== 'GET') {
    return undefined;
  }

  try {
    const { href, origin, pathname, search } = WINDOW.location;
    const url = new URL(getVoidClient().toUrlString?.(target) ?? String(target), href);
    // Back and forward change the location before the visit, so the history handler is first.
    return url.origin === origin && url.pathname + url.search !== pathname + search ? url : undefined;
  } catch {
    return undefined;
  }
}

function _voidRouterBrowserTracingIntegration(
  options: Parameters<typeof browserTracingIntegration>[0] = {},
): Integration {
  const integration = browserTracingIntegration({
    ...options,
    instrumentPageLoad: false,
    instrumentNavigation: false,
  });
  const { instrumentPageLoad = true, instrumentNavigation = true } = options;

  return {
    ...integration,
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

      // With span streaming, span names must have a low cardinality, so the URL is not a fallback.
      const isStreaming = hasSpanStreamingEnabled(client);
      const pageloadUrl = new URL(WINDOW.location.href);
      let pageloadSpan: Span | undefined;

      if (instrumentPageLoad) {
        pageloadSpan = startBrowserTracingPageLoadSpan(client, {
          name: resolveRoute(pageloadUrl, client) || (isStreaming ? PAGELOAD_SPAN_NAME_FALLBACK : pageloadUrl.pathname),
          attributes: { ...getRouteAttributes(client, pageloadUrl), [SENTRY_ORIGIN]: 'auto.pageload.void' },
        });
      }

      // The visit that runs now. Its history entry comes only after its data.
      let currentVisit: { span: Span | undefined } | undefined;

      const startNavigation = (url: URL): Span | undefined =>
        startBrowserTracingNavigationSpan(
          client,
          {
            name: resolveRoute(url, client) || (isStreaming ? NAVIGATION_SPAN_NAME_FALLBACK : url.pathname),
            attributes: { ...getRouteAttributes(client, url), [SENTRY_ORIGIN]: 'auto.navigation.void' },
          },
          { url: url.href },
        );

      const updateRoute = (span: Span | undefined, url: URL): void => {
        const route = resolveRoute(url, client);
        if (span && route) {
          span.updateName(route);
          span.setAttributes(getRouteAttributes(client, url));
        }
      };

      if (instrumentNavigation) {
        addHistoryInstrumentationHandler(({ to, from }) => {
          const url = new URL(getAbsoluteUrl(to));
          if (currentVisit) {
            // A redirect can end on another page than the visit asked for.
            updateRoute(currentVisit.span, url);
          } else if (from !== undefined || url.href !== pageloadUrl.href) {
            startNavigation(url);
          }
        });
      }

      const onRouter = (router: VoidRouter): void => {
        // The `appSetup` file of a Vue app runs `Sentry.init()` before Void knows its pages.
        updateRoute(pageloadSpan, pageloadUrl);

        if (instrumentNavigation) {
          fill(router, 'visit', (visit: VoidRouter['visit']) => (target: unknown, visitOptions?: VisitOptions) => {
            const url = getVisitUrl(target, visitOptions);
            if (!url) {
              return visit.call(router, target, visitOptions);
            }

            const startedVisit = (currentVisit = { span: startNavigation(url) });
            return handleCallbackErrors(
              () => visit.call(router, target, visitOptions),
              () => {},
              () => {
                if (currentVisit === startedVisit) {
                  currentVisit = undefined;
                }
              },
            );
          });
        }
      };

      const voidClient = getVoidClient();
      if (voidClient.router) {
        onRouter(voidClient.router);
      } else {
        voidClient.onRouter = onRouter;
      }
    },
  };
}

/**
 * Traces pageloads and navigations in Void apps with Pages (`void` >=1.18 <2), with spans named after the page, for
 * example `/users/[id]`. Use it in place of `browserTracingIntegration`. The app must also have the Sentry Vite plugin,
 * for example from `@sentry/cloudflare/vite` or `@sentry/node/vite`.
 *
 * @example
 * ```ts
 * // pages/layout.tsx
 * Sentry.init({
 *   dsn: '__DSN__',
 *   integrations: [Sentry.voidRouterBrowserTracingIntegration()],
 *   tracesSampleRate: 1.0,
 * });
 * ```
 */
export const voidRouterBrowserTracingIntegration = defineIntegration(_voidRouterBrowserTracingIntegration);
