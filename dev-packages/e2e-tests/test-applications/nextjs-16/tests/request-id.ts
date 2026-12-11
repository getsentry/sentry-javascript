import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';

export function hasRequestId(span: SerializedStreamedSpan, requestId: string): boolean {
  const header = span.attributes['http.request.header.x-request-id'];
  return header?.type === 'array' && header.value[0] === requestId;
}
