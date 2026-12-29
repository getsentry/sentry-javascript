import type { SerializedTraceData } from '@sentry/core';
import { debug, GLOBAL_OBJ, isSharedCacheable, timestampInSeconds } from '@sentry/core';
import { _INTERNAL_getCacheOriginMetaTags, _INTERNAL_getRootSpanSentryTrace } from '@sentry/core/server';
import type { H3Event } from 'h3';
import type { NuxtRenderHTMLContext } from 'nuxt/app';
import { addSentryTracingMetaTags, getEventRequestInfo } from '../utils';

/** Global flag set by the generated runtime-flags module to the Nitro preset of the server build. */
export const NUXT_NITRO_PRESET_FLAG = '__SENTRY_NUXT_NITRO_PRESET__';

// Presets on which a platform cache serves `isr` pages. On all other presets (also `vercel-edge` and
// `netlify-edge`), Nitro ignores `isr` and renders the page for each request.
const PLATFORM_ISR_PRESETS = new Set(['vercel', 'netlify', 'netlify-legacy', 'netlify-builder']);

interface RequestStartContext {
  // In seconds.
  _sentryRequestStart?: number;
}

interface PageMetaTagsContext {
  _sentryPageMetaTags?: { tracingTags: string; cacheOriginTags: string };
}

interface RouteRulesContext {
  // Nitro v2: the Nuxt renderer writes the merged rules here before `render:html`.
  _nitro?: { routeRules?: RouteRules };
  // Nitro v3: the rules by name, without the rules set to `false`.
  routeRules?: RouteRules;
}

interface RouteRules {
  cache?: unknown;
  isr?: unknown;
}

/**
 * Records when a request started. Nitro calls `render:html` only after the whole render, so the render start has to be
 * taken earlier. The `request` hook also fires for the requests of the prerenderer, and a background revalidation of a
 * cached route sees the context of the request that started it.
 */
export function recordRequestStart(event: H3Event): void {
  (event.context as RequestStartContext)._sentryRequestStart = timestampInSeconds();
}

/**
 * Adds the Sentry meta tags to a rendered page. A page that other visitors get too has a
 * `sentry-cache-origin` tag instead of `sentry-trace` and `baggage`, so that no visitor continues the
 * trace of the render. A page is reused when it is prerendered, when a Nitro route rule caches it, or
 * when its response headers let a shared cache, such as a CDN, store it.
 */
export function addSentryPageMetaTags(
  head: NuxtRenderHTMLContext['head'],
  event: H3Event,
  traceData?: SerializedTraceData,
): void {
  const isPrerender = isPrerenderRequest(event);
  // Sentry skips its server init in the prerender build, so a prerendered page has no trace to link.
  const renderTrace = isPrerender ? undefined : (traceData?.['sentry-trace'] ?? _INTERNAL_getRootSpanSentryTrace());
  const requestStart = (event.context as RequestStartContext | undefined)?._sentryRequestStart ?? timestampInSeconds();
  const cacheOriginTags = _INTERNAL_getCacheOriginMetaTags(renderTrace, requestStart);

  if (isPrerender || isCachedRoute(event) || isSharedCacheableResponse(event)) {
    debug.log(`Adding the Sentry cache origin meta tag to the reused page ${getEventRequestInfo(event).path}.`);
    head.push(cacheOriginTags);
    return;
  }

  const tracingTags = addSentryTracingMetaTags(head, traceData);
  if (tracingTags && event.context) {
    (event.context as PageMetaTagsContext)._sentryPageMetaTags = { tracingTags, cacheOriginTags };
  }
}

/**
 * Replaces the tracing meta tags of a rendered page with a `sentry-cache-origin` tag when a response
 * header set after `render:html` lets a shared cache store the page.
 *
 * Nitro v2 calls `beforeResponse` once the headers from `render:response` are on the event. Nitro v3 has
 * no hook that can still change the document at that point.
 */
export function replaceTracingMetaTags(event: H3Event, response: { body?: unknown }): void {
  const tags = (event.context as PageMetaTagsContext | undefined)?._sentryPageMetaTags;
  if (!tags || !isSharedCacheableResponse(event)) {
    return;
  }

  // Without a `render:response` listener of the app, Nuxt passes the document encoded as UTF-8.
  const html = ArrayBuffer.isView(response.body) ? new TextDecoder().decode(response.body) : response.body;
  if (typeof html === 'string') {
    response.body = html.replace(tags.tracingTags, () => tags.cacheOriginTags);
  }
}

function isSharedCacheableResponse(event: H3Event): boolean {
  // h3 v2 (Nitro v3) keeps the response headers on `event.res`.
  const { res } = event as unknown as { res?: { headers?: Headers } };
  return isSharedCacheable(name => (event.node?.res?.getHeader(name) ?? res?.headers?.get(name))?.toString());
}

// The Nitro prerenderer sends this header with each route it renders (Nitro v2 and v3). h3 v2 deprecates
// `event.headers`, so a later h3 can remove it. Then the page gets the live tags and does not fail.
function isPrerenderRequest(event: H3Event): boolean {
  return !!event.headers?.has?.('x-nitro-prerender');
}

// Nitro changes `swr` rules into `cache` rules, so `cache` covers both.
function isCachedRoute(event: H3Event): boolean {
  const context = event.context as RouteRulesContext | undefined;
  const routeRules = context?._nitro?.routeRules ?? context?.routeRules;
  return !!routeRules?.cache || (!!routeRules?.isr && hasPlatformIsr());
}

function hasPlatformIsr(): boolean {
  const preset = (GLOBAL_OBJ as typeof GLOBAL_OBJ & { [NUXT_NITRO_PRESET_FLAG]?: unknown })[NUXT_NITRO_PRESET_FLAG];
  return typeof preset === 'string' && PLATFORM_ISR_PRESETS.has(preset);
}
