import type { Context, TextMapGetter, TextMapSetter, TracerProvider } from '@opentelemetry/api';
import { defaultTextMapGetter, defaultTextMapSetter, propagation, trace } from '@opentelemetry/api';
import {
  HTTP_METHOD,
  HTTP_REQUEST_METHOD,
  HTTP_TARGET,
  SENTRY_SEGMENT_NAME_SOURCE,
  URL_PATH,
  URL_TEMPLATE,
} from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import {
  _INTERNAL_CACHE_ORIGIN_META_TAG_NAME,
  _INTERNAL_RENDER_START_META_TAG_NAME,
  extractTraceparentData,
  getRootSpan,
  GLOBAL_OBJ,
  spanToJSON,
  timestampInSeconds,
} from '@sentry/core';
import { _INTERNAL_getRenderStart } from '@sentry/core/server';
import { SentryPropagator } from '@sentry/opentelemetry';
import { ATTR_NEXT_SPAN_TYPE } from '../common/nextSpanAttributes';
import { createLiveRootSpanAdapter } from '../common/utils/liveRootSpanAdapter';
import { getMiddlewareSegmentForPath } from '../common/utils/middlewareSegmentName';
import {
  createTraceHandOff,
  extractTraceHandOff,
  getTraceHandOffParentSpanId,
  isTraceHandOffContext,
} from '../common/utils/traceHandOff';
import { isPrerenderContext, markPrerendersOnTracerProvider } from './prerenderContext';

const globalWithInjectedValues = GLOBAL_OBJ as typeof GLOBAL_OBJ & { _sentryDeterministicPrerenders?: string };

function hasDeterministicPrerenders(): boolean {
  return (
    (process.env._sentryDeterministicPrerenders || globalWithInjectedValues._sentryDeterministicPrerenders) === 'true'
  );
}

/**
 * A `SentryPropagator` that does not hand out the trace meta tags of a document while Next.js
 * prerenders it. Trace context baked into a prerendered shell would be replayed to every visitor the
 * shell is served to, so the browser could continue a trace that never handled its request. The shell
 * gets the prerender's trace in a `sentry-cache-origin` tag instead, which the client only links, and
 * the start of the linked span in a `sentry-render-start` tag.
 *
 * Both values change with every prerender, and a platform such as Vercel bills an ISR regeneration only
 * if its output changed. So the shell only gets them when the client can link the prerender, which is
 * when the prerender is sampled and the `deterministicPrerenders` build option is off. Otherwise it gets
 * an empty `sentry-cache-origin` tag, which still marks the pageload as served from a prerender.
 *
 * It also hands the trace of a proxy over to its render. Since 16.4.3, Next.js does that with the W3C `traceparent`
 * and `tracestate` request headers only, which `SentryPropagator` neither injects by default nor extracts.
 *
 * The SDK registers it when it sets up OpenTelemetry. An app that sets up OpenTelemetry itself
 * registers it in place of `SentryPropagator` and calls `markPrerendersOnTracerProvider` with its
 * tracer provider, which this propagator relies on to recognize a prerender and the hand-off to a render.
 */
export class NextSentryPropagator extends SentryPropagator {
  /** @inheritDoc */
  public inject(ctx: Context, carrier: unknown, setter: TextMapSetter): void {
    if (!Array.isArray(carrier) && isTraceHandOffContext(ctx)) {
      this._injectTraceHandOff(ctx, carrier, setter);
      return;
    }

    // Next.js collects the meta tag values into an array; every other caller, such as the outgoing
    // request instrumentations, passes a headers object and keeps propagating during a prerender.
    if (!Array.isArray(carrier) || !isPrerenderContext(ctx)) {
      super.inject(ctx, carrier, setter);
      return;
    }

    const values: Record<string, string> = {};
    super.inject(ctx, values, defaultTextMapSetter);
    const sentryTrace = values['sentry-trace'];
    if (!sentryTrace) {
      return;
    }

    if (hasDeterministicPrerenders() || !extractTraceparentData(sentryTrace)?.parentSampled) {
      setter.set(carrier, _INTERNAL_CACHE_ORIGIN_META_TAG_NAME, '');
    } else {
      setter.set(carrier, _INTERNAL_CACHE_ORIGIN_META_TAG_NAME, sentryTrace);
      // Next.js computes the meta tags at the start of `prerenderToStream`, so the current time is the render start.
      const renderStart = _INTERNAL_getRenderStart(trace.getSpan(ctx), timestampInSeconds());
      setter.set(carrier, _INTERNAL_RENDER_START_META_TAG_NAME, String(renderStart));
    }
  }

  /** @inheritDoc */
  public extract(ctx: Context, carrier: unknown, getter: TextMapGetter): Context {
    const handOff = extractTraceHandOff(
      getter.get(carrier, 'traceparent'),
      getter.get(carrier, 'tracestate'),
      getter.get(carrier, 'sentry-trace'),
    );
    return handOff ? super.extract(ctx, handOff, defaultTextMapGetter) : super.extract(ctx, carrier, getter);
  }

  /** Adds the trace context Next.js hands from a proxy to its render to the Sentry trace headers. */
  private _injectTraceHandOff(ctx: Context, carrier: unknown, setter: TextMapSetter): void {
    const span = trace.getSpan(ctx);
    if (span) {
      nameProxyRootSpan(span);
    }

    const headers: Record<string, string> = {};
    super.inject(ctx, headers, defaultTextMapSetter);
    const handOff = createTraceHandOff(headers['sentry-trace'], headers.baggage, getTraceHandOffParentSpanId(ctx));
    for (const [key, value] of Object.entries({ ...headers, ...handOff })) {
      setter.set(carrier, key, value);
    }
  }
}

/**
 * next-server hands the trace over in the middleware pass of `BaseServer.handleRequest`, before the middleware span
 * starts and names its root span after the route. Named now, the dynamic sampling context the render takes over
 * carries the route as well.
 */
function nameProxyRootSpan(span: Span): void {
  const rootSpan = getRootSpan(span);
  const attributes = spanToJSON(rootSpan).attributes;
  if (attributes?.[ATTR_NEXT_SPAN_TYPE] !== 'BaseServer.handleRequest') {
    return;
  }

  // oxlint-disable-next-line typescript/no-deprecated
  const method = attributes[HTTP_REQUEST_METHOD] ?? attributes[HTTP_METHOD];
  // oxlint-disable-next-line typescript/no-deprecated
  const target = attributes[URL_PATH] ?? attributes[HTTP_TARGET];
  if (typeof method !== 'string') {
    return;
  }

  // Unlike the path of the proxy, the path of the request span of next-server includes the `basePath`.
  const segment = getMiddlewareSegmentForPath(method.toUpperCase(), typeof target === 'string' ? target : undefined);
  createLiveRootSpanAdapter(rootSpan).setName(segment.name);
  rootSpan.setAttributes({ [SENTRY_SEGMENT_NAME_SOURCE]: 'route', [URL_TEMPLATE]: segment.route });
}

/**
 * Makes the tracer provider the Node SDK registered mark prerenders on the OpenTelemetry context, and
 * replaces the propagator it registered with one that hands out no meta tags on a marked context.
 */
export function registerNextSentryPropagator(provider: TracerProvider): void {
  markPrerendersOnTracerProvider(provider);

  // The OpenTelemetry API refuses a second global propagator, so the one from the Node SDK setup has
  // to be unregistered first.
  propagation.disable();
  propagation.setGlobalPropagator(new NextSentryPropagator());
}
