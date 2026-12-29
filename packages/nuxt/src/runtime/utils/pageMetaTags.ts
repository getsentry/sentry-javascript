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

interface TracingMetaTagsContext {
  // The tracing meta tags added to a page that no shared cache could store at `render:html`, and the
  // `sentry-trace` of its render.
  _sentryTracingMetaTags?: { tags: string; renderTrace?: string };
}

type HeaderGetter = (name: string) => string | undefined;

interface RenderResponse {
  body?: unknown;
  headers?: Record<string, unknown>;
}

interface ResponseEvent {
  // h3 v1 (Nitro v2)
  node?: { res?: { getHeader?: (name: string) => unknown } };
  // h3 v2 (Nitro v3)
  res?: { headers?: Headers };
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

  if (isPrerender || isCachedRoute(event) || isSharedCacheable(getResponseHeaderGetter(event))) {
    head.push(getCacheOriginMetaTags(event, renderTrace));
    return;
  }

  const tags = addSentryTracingMetaTags(head, traceData);
  if (tags && event.context) {
    (event.context as TracingMetaTagsContext)._sentryTracingMetaTags = { tags, renderTrace };
  }
}

/**
 * Replaces the tracing meta tags of a rendered page with a `sentry-cache-origin` tag when a response
 * header set after `render:html` lets a shared cache store the page. Pass it to `afterEach` of the Nitro
 * v2 hooks: after the last `render:response` listener, the document and its headers are final.
 */
export function replaceTracingMetaTagsAfterRenderResponse({ name, args }: { name: string; args: unknown[] }): void {
  if (name !== 'render:response') {
    return;
  }

  const [response, renderContext] = args as [RenderResponse | undefined, { event?: H3Event } | undefined];
  const event = renderContext?.event;
  const tracingMetaTags = (event?.context as TracingMetaTagsContext | undefined)?._sentryTracingMetaTags;
  if (!response || !event || !tracingMetaTags) {
    return;
  }

  const getEventHeader = getResponseHeaderGetter(event);
  const getHeader: HeaderGetter = headerName =>
    getRecordHeader(response.headers, headerName) ?? getEventHeader(headerName);
  if (!isSharedCacheable(getHeader)) {
    return;
  }

  const body = response.body;
  // Without a `render:response` listener of the app, Nuxt passes the document encoded as UTF-8.
  const isEncoded = ArrayBuffer.isView(body);
  const html = isEncoded ? new TextDecoder().decode(body) : body;
  if (typeof html !== 'string' || !html.includes(tracingMetaTags.tags)) {
    return;
  }

  const cacheOriginMetaTags = getCacheOriginMetaTags(event, tracingMetaTags.renderTrace);
  const replaced = html.replace(tracingMetaTags.tags, () => cacheOriginMetaTags);
  response.body = isEncoded ? new TextEncoder().encode(replaced) : replaced;
}

function getCacheOriginMetaTags(event: H3Event, renderTrace: string | undefined): string {
  debug.log(`Adding the Sentry cache origin meta tag to the reused page ${getEventRequestInfo(event).path}.`);
  const requestStart = (event.context as RequestStartContext | undefined)?._sentryRequestStart ?? timestampInSeconds();
  return _INTERNAL_getCacheOriginMetaTags(renderTrace, requestStart);
}

function getResponseHeaderGetter(event: H3Event): HeaderGetter {
  const { node, res } = event as unknown as ResponseEvent;
  return name => {
    const value = node?.res?.getHeader ? node.res.getHeader(name) : res?.headers?.get(name);
    if (value === undefined || value === null) {
      return undefined;
    }
    return Array.isArray(value) ? value.join(', ') : String(value);
  };
}

// The renderer of older Nuxt versions passes a plain record with header names in any case.
function getRecordHeader(headers: Record<string, unknown> | undefined, name: string): string | undefined {
  if (!headers) {
    return undefined;
  }
  const key = Object.keys(headers).find(key => key.toLowerCase() === name);
  const value = key === undefined ? undefined : headers[key];
  return value === undefined || value === null ? undefined : String(value);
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
