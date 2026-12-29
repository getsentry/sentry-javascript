import type { Client, Span } from '@sentry/core';
import {
  hasSpanStreamingEnabled,
  NAVIGATION_SPAN_NAME_FALLBACK,
  PAGELOAD_SPAN_NAME_FALLBACK,
  ROUTER_SPAN_NAME_FALLBACK,
} from '@sentry/core';
import { _INTERNAL_withCacheOrigin } from '@sentry/core/browser';
import {
  getIsolationScope,
  startBrowserTracingNavigationSpan,
  startBrowserTracingPageLoadSpan,
  startInactiveSpan,
  WINDOW,
} from '@sentry/svelte';
import {
  SENTRY_SEGMENT_NAME_SOURCE,
  SENTRY_OP,
  URL_TEMPLATE,
  SENTRY_ORIGIN,
  SENTRY_SVELTEKIT_NAVIGATION_FROM,
  SENTRY_SVELTEKIT_NAVIGATION_TO,
  SENTRY_SVELTEKIT_NAVIGATION_TYPE,
} from '@sentry/conventions/attributes';
import { NAVIGATION, PAGELOAD, ROUTER } from '@sentry/conventions/op';
import type { Navigation, Page } from '@sveltejs/kit';
// eslint-disable-next-line typescript/no-deprecated
import { navigating, page } from '$app/stores';
import type { Readable } from 'svelte/store';

/**
 * SvelteKit 2 / Svelte 4 browser tracing (`$app/stores`). Selected at build time, so it's only
 * bundled on Kit 2 (where `$app/state` may not exist).
 * @internal
 */
export function instrumentSvelteKitTracing(
  client: Client,
  options: { instrumentPageLoad?: boolean; instrumentNavigation?: boolean },
): void {
  if (options.instrumentPageLoad !== false) {
    // eslint-disable-next-line typescript/no-deprecated
    _instrumentPageload(client, page);
  }

  if (options.instrumentNavigation !== false) {
    // eslint-disable-next-line typescript/no-deprecated
    _instrumentNavigations(client, navigating);
  }
}

function _instrumentPageload(client: Client, pageStore: Readable<Page>): void {
  const initialPath = WINDOW.location?.pathname;

  const pageloadSpan = startBrowserTracingPageLoadSpan(
    client,
    _INTERNAL_withCacheOrigin(
      {
        // With span streaming, span names have to be low cardinality. The route id is only available
        // asynchronously, which updates the span name then.
        name: hasSpanStreamingEnabled(client) ? PAGELOAD_SPAN_NAME_FALLBACK : initialPath,
        attributes: {
          [SENTRY_OP]: PAGELOAD,
          [SENTRY_ORIGIN]: 'auto.pageload.sveltekit',
          [SENTRY_SEGMENT_NAME_SOURCE]: 'url',
        },
      },
      'static',
    ),
  );
  if (!pageloadSpan) {
    return;
  }

  pageStore.subscribe(pageState => {
    if (!pageState) {
      return;
    }

    const routeId = pageState.route?.id;

    if (routeId) {
      pageloadSpan.updateName(routeId);
      pageloadSpan.setAttributes({ [SENTRY_SEGMENT_NAME_SOURCE]: 'route', [URL_TEMPLATE]: routeId });
      getIsolationScope().setTransactionName(routeId);
    }
  });
}

/**
 * Use the `navigating` store to start a transaction on navigations.
 */
function _instrumentNavigations(client: Client, navigatingStore: Readable<Navigation | null>): void {
  let routingSpan: Span | undefined;

  navigatingStore.subscribe(navigation => {
    if (!navigation) {
      // `navigating` emits a 'null' value when the navigation is completed.
      // So in this case, we can finish the routing span. If the span was an idle span,
      // it will finish automatically and if it was user-created users also need to finish it.
      if (routingSpan) {
        routingSpan.end();
        routingSpan = undefined;
      }
      return;
    }

    const from = navigation.from;
    const to = navigation.to;

    // for the origin we can fall back to window.location.pathname because in this emission, it still is set to the origin path
    const rawRouteOrigin = from?.url.pathname || WINDOW.location?.pathname;

    const rawRouteDestination = to?.url.pathname;

    // We don't want to create transactions for navigations of same origin and destination.
    // We need to look at the raw URL here because parameterized routes can still differ in their raw parameters.
    if (rawRouteOrigin === rawRouteDestination) {
      return;
    }

    const parameterizedRouteOrigin = from?.route.id;
    const parameterizedRouteDestination = to?.route.id;

    if (routingSpan) {
      // If a routing span is still open from a previous navigation, we finish it.
      routingSpan.end();
    }

    const navigationInfo = {
      // oxlint-disable-next-line typescript/no-deprecated -- Preserve the existing attribute name.
      [SENTRY_SVELTEKIT_NAVIGATION_TYPE]: navigation.type,
      // oxlint-disable-next-line typescript/no-deprecated -- Preserve the existing attribute name.
      [SENTRY_SVELTEKIT_NAVIGATION_FROM]: parameterizedRouteOrigin || undefined,
      // oxlint-disable-next-line typescript/no-deprecated -- Preserve the existing attribute name.
      [SENTRY_SVELTEKIT_NAVIGATION_TO]: parameterizedRouteDestination || undefined,
    };

    startBrowserTracingNavigationSpan(
      client,
      {
        // With span streaming, span names have to be low cardinality, so we can't fall back to the URL.
        name:
          parameterizedRouteDestination ||
          (hasSpanStreamingEnabled(client) ? NAVIGATION_SPAN_NAME_FALLBACK : rawRouteDestination || 'unknown'),
        attributes: {
          [SENTRY_OP]: NAVIGATION,
          [SENTRY_ORIGIN]: 'auto.navigation.sveltekit',
          [SENTRY_SEGMENT_NAME_SOURCE]: parameterizedRouteDestination ? 'route' : 'url',
          ...(parameterizedRouteDestination && { [URL_TEMPLATE]: parameterizedRouteDestination }),
          ...navigationInfo,
        },
      },
      { url: to?.url.href },
    );

    routingSpan = startInactiveSpan({
      // With span streaming, span names have to be low cardinality, and this span carries no route
      // of its own, so it's the fallback.
      name: hasSpanStreamingEnabled(client) ? ROUTER_SPAN_NAME_FALLBACK : 'SvelteKit Route Change',
      attributes: {
        [SENTRY_OP]: ROUTER,
        [SENTRY_ORIGIN]: 'auto.ui.sveltekit',
        ...navigationInfo,
      },
      onlyIfParent: true,
    });
  });
}
