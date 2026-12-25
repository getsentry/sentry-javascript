import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';
import { getSpanOp } from '@sentry-internal/test-utils';
import { SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { MIDDLEWARE } from '@sentry/conventions/op';

/**
 * In dev, Nitro's runner (env-runner >=0.3.12) puts its own srvx middleware in front of the app, so the h3 spans run
 * inside that middleware's span instead of directly under the segment span.
 */
export function getAllowedH3ParentSpanIds(
  spans: SerializedStreamedSpan[],
  segmentSpan: SerializedStreamedSpan,
): string[] {
  const srvxMiddlewareSpans = spans.filter(
    span =>
      span.attributes[SENTRY_ORIGIN]?.value === 'auto.http.nitro.srvx' &&
      getSpanOp(span) === MIDDLEWARE &&
      span.parent_span_id === segmentSpan.span_id,
  );

  return [segmentSpan, ...srvxMiddlewareSpans].map(span => span.span_id);
}
