import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';

export function hasRequestId(span: SerializedStreamedSpan, requestId: string): boolean {
  const values = span.attributes['http.request.header.x-request-id']?.value;
  return Array.isArray(values) && values.includes(requestId);
}
