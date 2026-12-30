import { MIDDLEWARE } from '@sentry/conventions/op';
import { SENTRY_SEGMENT_NAME_SOURCE, URL_TEMPLATE } from '@sentry/conventions/attributes';

import { stripUrlQueryAndFragment } from '@sentry/core';
import { ATTR_NEXT_SPAN_NAME, ATTR_NEXT_SPAN_TYPE } from './nextSpanAttributes';
import type { MutableRootSpan } from './utils/liveRootSpanAdapter';
import { getMiddlewareSegment } from './utils/middlewareSegmentName';

/**
 * Normalizes the transaction name and op for the root span of a Next.js proxy (middleware) run.
 *
 * The root span is `Middleware.execute`, or the `Next.request` span that Next.js 16.4.3+ inserts around it when it runs
 * the proxy separately from the render without an incoming trace (e.g. on Vercel).
 *
 * On the Edge runtime, middleware always runs in a detached sandbox, so `Middleware.execute` is the root span.
 * On the Node.js runtime, this is the case since vercel/next.js#95306, where in-process
 * middleware runs in a detached OTel context instead of inside the `BaseServer.handleRequest` span.
 *
 * Older Next.js versions append the full URL to the middleware span name (e.g. `middleware GET /foo?bar=1`),
 * producing high-cardinality transaction names. We collapse the name to `middleware {METHOD}` (plus the route, see
 * `getMiddlewareSegment`) when possible, and strip query/fragment otherwise.
 */
export function enhanceMiddlewareRootSpan(span: MutableRootSpan): void {
  const attributes = span.getAttributes();
  const spanType = attributes[ATTR_NEXT_SPAN_TYPE];

  if (spanType !== 'Middleware.execute' && spanType !== 'Next.request') {
    return;
  }

  span.setOp(MIDDLEWARE);

  const spanName = attributes[ATTR_NEXT_SPAN_NAME];
  if (typeof spanName !== 'string' || !spanName || !span.getName()) {
    return;
  }

  const segment = getMiddlewareSegment(attributes);
  if (segment) {
    span.setName(segment.name);
    span.setAttribute(SENTRY_SEGMENT_NAME_SOURCE, 'route');
    if (segment.route) {
      span.setAttribute(URL_TEMPLATE, segment.route);
    }
  } else if (spanType === 'Middleware.execute') {
    span.setName(stripUrlQueryAndFragment(spanName));
  }
}
