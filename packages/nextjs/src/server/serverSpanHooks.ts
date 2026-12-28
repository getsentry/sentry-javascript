import {
  FAAS_COLDSTART,
  SENTRY_SEGMENT_NAME_SOURCE,
  HTTP_METHOD,
  HTTP_REQUEST_METHOD,
  HTTP_ROUTE,
  SENTRY_OP,
  SENTRY_ORIGIN,
  URL_TEMPLATE,
} from '@sentry/conventions/attributes';
import { MIDDLEWARE } from '@sentry/conventions/op';
import type { Client, Options, Span } from '@sentry/core';
import {
  getIsolationScope,
  getRootSpan,
  hasSpanStreamingEnabled,
  HTTP_SPAN_NAME_FALLBACK,
  spanToJSON,
} from '@sentry/core';
import { enhanceMiddlewareRootSpan } from '../common/enhanceMiddlewareRootSpan';
import { getMiddlewareSegment } from '../common/utils/middlewareSegmentName';
import { ATTR_NEXT_ROUTE, ATTR_NEXT_SPAN_NAME, ATTR_NEXT_SPAN_TYPE } from '../common/nextSpanAttributes';
import { TRANSACTION_ATTR_SHOULD_DROP_TRANSACTION } from '../common/span-attributes-with-logic-attached';
import { addHeadersAsAttributes } from '../common/utils/addHeadersAsAttributes';
import { backfillHttpServerStatus } from '../common/utils/backfillHttpServerStatus';
import { dropMiddlewareTunnelRequests } from '../common/server/utils/dropMiddlewareTunnelRequests';
import { createLiveRootSpanAdapter } from '../common/utils/liveRootSpanAdapter';
import { maybeForkIsolationScopeForRootSpan } from '../common/server/utils/forkIsolationScopeForRootSpan';
import { setUrlProcessingMetadata } from '../common/utils/setUrlProcessingMetadata';
import { maybeEnhanceServerComponentSpanName } from '../common/utils/tracingUtils';
import { isRequestIsolated } from '../edge/isolateRequestsOnTracerProvider';
import { enhanceHandleRequestRootSpan } from './enhanceHandleRequestRootSpan';
import {
  maybeCleanupQueueSpan,
  maybeEnrichQueueConsumerSpan,
  maybeEnrichQueueProducerSpan,
} from './vercelQueuesMonitoring';

const NEXTJS_ERROR_PAGE_ROUTES = ['/500', '/_error'];

const INSTRUMENTATION_SPAN_TYPES: unknown[] = ['Instrumentation.loadModule', 'Instrumentation.register'];

export const NEXTJS_SERVER_IGNORE_SPANS: NonNullable<Options['ignoreSpans']> = [
  // Static assets (matches `_next/static` anywhere in the name to handle custom basePath)
  /^GET (\/.*)?\/_next\/static\//,
  // Dev source-map fetch endpoints
  /\/__nextjs_original-stack-frame/,
  // Pages router /404
  /^\/404$/,
  // App router /404 and /_not-found segments (any HTTP method)
  /^(GET|HEAD|POST|PUT|DELETE|CONNECT|OPTIONS|TRACE|PATCH) \/(404|_not-found)$/,
  // Root transactions named "NextServer.getRequestHandler" containing useless tracing
  /^NextServer\.getRequestHandler$/,
  // Spans flagged via TRANSACTION_ATTR_SHOULD_DROP_TRANSACTION
  // (set in `dropMiddlewareTunnelRequests` during `spanStart`)
  { attributes: { [TRANSACTION_ATTR_SHOULD_DROP_TRANSACTION]: true } },
];

/**
 * Registers the hooks that name, enrich and filter the spans and events of the Next.js server on `client`.
 */
export function addNextjsServerSpanHooks(client: Client): void {
  // Drops the setup spans that `next start` creates at boot, which would become segments of their own. This hook only
  // runs for spans without a local parent, so setup spans inside a request are kept. `ignoreSpans` would drop both.
  client.on('beforeSampling', samplingData => {
    if (INSTRUMENTATION_SPAN_TYPES.includes(samplingData.spanAttributes[ATTR_NEXT_SPAN_TYPE])) {
      samplingData.parentSampled = false;
    }
  });

  client.on('spanStart', span => handleOnSpanStart(span, client));

  // Normalize name/op/source/status on the request root span at span end, before it is serialized into
  // a transaction event (legacy) or streamed span JSON. Running on the live span means both lifecycles
  // pick up the changes from one place, and the queue hook below sees the finalized status.
  client.on('spanEnd', span => {
    if (span !== getRootSpan(span)) {
      return;
    }

    const mutableRootSpan = createLiveRootSpanAdapter(span);
    enhanceHandleRequestRootSpan(mutableRootSpan);
    enhanceMiddlewareRootSpan(mutableRootSpan);
    backfillHttpServerStatus(span);
  });

  client.on('spanEnd', maybeCleanupQueueSpan);

  client.on('preprocessEvent', event => {
    setUrlProcessingMetadata(event);
  });
}

type SpanAttributes = ReturnType<typeof spanToJSON>['attributes'];

/**
 * Hoists the parameterized route that a Next.js span carries in `next.route` up to the root span, as its name and
 * `http.route`.
 */
function maybeHoistRouteToRootSpan(
  spanAttributes: SpanAttributes,
  rootSpan: Span,
  rootSpanAttributes: SpanAttributes,
): void {
  if (typeof spanAttributes?.[ATTR_NEXT_ROUTE] !== 'string') {
    return;
  }

  const route = spanAttributes[ATTR_NEXT_ROUTE].replace(/\/route$/, '');
  // When middleware throws, Next.js renders its error page. A root span that the middleware named keeps that name, as
  // on Node.js. A 404 page still names the root span.
  const isErrorPageBehindMiddleware =
    NEXTJS_ERROR_PAGE_ROUTES.includes(route) && rootSpanAttributes?.[SENTRY_SEGMENT_NAME_SOURCE] === 'route';
  // eslint-disable-next-line typescript/no-deprecated
  const method = rootSpanAttributes?.[HTTP_REQUEST_METHOD] || rootSpanAttributes?.[HTTP_METHOD];

  const rootSpanName = rootSpanAttributes?.[ATTR_NEXT_SPAN_NAME];
  const isNamedByMiddleware = typeof rootSpanName === 'string' && rootSpanName.startsWith('middleware ');

  // Only hoist the http.route attribute if the transaction doesn't already have it
  if (!method || rootSpanAttributes?.[HTTP_ROUTE] || isErrorPageBehindMiddleware || isNamedByMiddleware) {
    return;
  }

  const name = typeof method === 'string' ? `${method} ${route}` : route;
  rootSpan.updateName(name);
  rootSpan.setAttributes({
    [HTTP_ROUTE]: route,
    // Preserving the original attribute despite internally not depending on it
    [ATTR_NEXT_ROUTE]: route,
    [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
  });

  // Update the isolation scope's transaction name so that non-transaction events
  // (e.g. captureMessage, captureException) also get the parameterized route.
  getIsolationScope().setTransactionName(name);

  // Enrich queue consumer spans (Vercel Queue push delivery via CloudEvent)
  maybeEnrichQueueConsumerSpan(rootSpan);
}

/** Names the root span after the middleware and sets the op of the middleware span. */
function handleMiddlewareSpanStart(
  span: Span,
  spanAttributes: SpanAttributes,
  rootSpan: Span,
  rootSpanAttributes: SpanAttributes,
): void {
  const middlewareName = spanAttributes?.[ATTR_NEXT_SPAN_NAME];
  span.setAttribute(SENTRY_OP, MIDDLEWARE);
  if (rootSpanAttributes?.[ATTR_NEXT_SPAN_TYPE] === undefined) {
    // The middleware runs inside a request span that Next.js did not start, e.g. the one of `withSentry` from
    // `@sentry/cloudflare`. That span gets the middleware name until a route span hoists its route, so a request
    // that the middleware answers is named like the middleware segment on Node.js.
    if (typeof middlewareName === 'string' && !rootSpanAttributes?.[HTTP_ROUTE]) {
      rootSpan.updateName(getMiddlewareSegment(spanAttributes)?.name ?? middlewareName);
      rootSpan.setAttribute(SENTRY_SEGMENT_NAME_SOURCE, 'route');
    }
  } else if (typeof middlewareName === 'string') {
    const segment = getMiddlewareSegment(spanAttributes);
    rootSpan.updateName(segment?.name ?? middlewareName);
    rootSpan.setAttributes({
      [ATTR_NEXT_SPAN_NAME]: middlewareName,
      [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
      [URL_TEMPLATE]: segment?.route,
    });
  }
  span.setAttribute(SENTRY_ORIGIN, 'auto');
}

/**
 * Handles the on span start event for Next.js spans.
 * This function is used to enhance the span with additional information such as the route, the method, the headers, etc.
 * It is called for every span that is started by Next.js.
 * @param span The span that is starting.
 * @param client The client the hook is registered on.
 */
export function handleOnSpanStart(span: Span, client: Client): void {
  const spanAttributes = spanToJSON(span).attributes;
  const rootSpan = getRootSpan(span);
  const rootSpanAttributes = spanToJSON(rootSpan).attributes;
  const isRootSpan = span === rootSpan;

  dropMiddlewareTunnelRequests(span, spanAttributes, client);

  // Since Next.js 16.4.3, the request that registers `instrumentation.ts` starts before the registration, so its
  // duration includes the setup. The user waited for it, so the duration stays and the segment gets marked instead.
  // Only on Vercel, as the first request of a self-hosted server is not a cold start of a function.
  if (process.env.VERCEL && !isRootSpan && INSTRUMENTATION_SPAN_TYPES.includes(spanAttributes?.[ATTR_NEXT_SPAN_TYPE])) {
    rootSpan.setAttribute(FAAS_COLDSTART, true);
  }

  // Next.js names the incoming-request span after the raw URL. With span streaming, span names have to
  // be low cardinality, so we replace it here at span start; the `next.route` hoisting below renames it
  // to `${method} ${route}` once Next.js reports a route.
  if (
    isRootSpan &&
    spanAttributes?.[ATTR_NEXT_SPAN_TYPE] === 'BaseServer.handleRequest' &&
    hasSpanStreamingEnabled(client)
  ) {
    // eslint-disable-next-line typescript/no-deprecated
    const method = spanAttributes[HTTP_REQUEST_METHOD] ?? spanAttributes[HTTP_METHOD];
    createLiveRootSpanAdapter(span).setName(
      (typeof method === 'string' ? method.toUpperCase() : '') || HTTP_SPAN_NAME_FALLBACK,
    );
  }

  // Next.js reads the trace context it hands over to the render inside this span, before the middleware span starts.
  // Named here, the dynamic sampling context of the trace carries the route.
  if (isRootSpan && spanAttributes?.[ATTR_NEXT_SPAN_TYPE] === 'Next.request') {
    const segment = getMiddlewareSegment(spanAttributes);
    if (segment) {
      createLiveRootSpanAdapter(span).setName(segment.name);
      span.setAttributes({ [SENTRY_SEGMENT_NAME_SOURCE]: 'route', [URL_TEMPLATE]: segment.route });
    }
  }

  maybeHoistRouteToRootSpan(spanAttributes, rootSpan, rootSpanAttributes);

  if (spanAttributes?.[ATTR_NEXT_SPAN_TYPE] === 'Middleware.execute') {
    handleMiddlewareSpanStart(span, spanAttributes, rootSpan, rootSpanAttributes);
  }

  // We want to skip span data inference for any spans generated by Next.js. Reason being that Next.js emits spans
  // with patterns (e.g. http.server spans) that will produce confusing data.
  if (spanAttributes?.[ATTR_NEXT_SPAN_TYPE] !== undefined) {
    span.setAttribute(SENTRY_ORIGIN, 'auto');
  }

  if (isRootSpan) {
    const headers = getIsolationScope().getScopeData().sdkProcessingMetadata?.normalizedRequest?.headers;
    addHeadersAsAttributes(headers, rootSpan);
  }

  if (!isRequestIsolated()) {
    maybeForkIsolationScopeForRootSpan(span, spanAttributes);
  }

  maybeEnhanceServerComponentSpanName(span, spanAttributes, rootSpanAttributes, client);

  // Enrich outgoing http.client spans targeting the Vercel Queues API (producer)
  maybeEnrichQueueProducerSpan(span);
}
