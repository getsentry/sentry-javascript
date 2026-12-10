import { MIDDLEWARE } from '@sentry/conventions/op';
import { HTTP_METHOD, HTTP_REQUEST_METHOD, SENTRY_SEGMENT_NAME_SOURCE } from '@sentry/conventions/attributes';

import { stripUrlQueryAndFragment } from '@sentry/core';
import { ATTR_NEXT_SPAN_NAME, ATTR_NEXT_SPAN_TYPE } from './nextSpanAttributes';

export interface MutableMiddlewareRootSpan {
  attributes: Record<string, unknown>;
  getName(): string | undefined;
  setName(name: string): void;
  setOp(op: string): void;
}

/** Matches the name Next.js gives a proxy run, `middleware {METHOD}`, and captures the method. */
export const MIDDLEWARE_SPAN_NAME_REGEX = /^middleware (GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)/;
const MIDDLEWARE_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];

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
 * producing high-cardinality transaction names. We collapse the name to `middleware {METHOD}` when possible,
 * and strip query/fragment otherwise.
 */
export function enhanceMiddlewareRootSpan(span: MutableMiddlewareRootSpan): void {
  const { attributes } = span;
  const spanType = attributes[ATTR_NEXT_SPAN_TYPE];

  if (spanType !== 'Middleware.execute' && spanType !== 'Next.request') {
    return;
  }

  span.setOp(MIDDLEWARE);

  const spanName = attributes[ATTR_NEXT_SPAN_NAME];
  if (typeof spanName !== 'string' || !spanName || !span.getName()) {
    return;
  }

  const method = getMiddlewareMethod(attributes);
  if (method) {
    span.setName(`middleware ${method}`);
    attributes[SENTRY_SEGMENT_NAME_SOURCE] = 'route';
  } else if (spanType === 'Middleware.execute') {
    span.setName(stripUrlQueryAndFragment(spanName));
  }
}

function getMiddlewareMethod(attributes: Record<string, unknown>): string | undefined {
  const spanName = attributes[ATTR_NEXT_SPAN_NAME];
  const methodFromName = typeof spanName === 'string' ? spanName.match(MIDDLEWARE_SPAN_NAME_REGEX)?.[1] : undefined;
  if (methodFromName) {
    return methodFromName;
  }

  // `Next.request` is named after the method only.
  // oxlint-disable-next-line typescript/no-deprecated
  const method = attributes[HTTP_REQUEST_METHOD] ?? attributes[HTTP_METHOD];
  return typeof method === 'string' && MIDDLEWARE_METHODS.includes(method) ? method : undefined;
}
