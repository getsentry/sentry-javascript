import { URL_FULL } from '@sentry/conventions/attributes';
import { getSpanOp } from '@sentry-internal/test-utils';
import type { SerializedStreamedSpan } from '@sentry/core';

export function getStringAttribute(span: SerializedStreamedSpan, key: string): string | undefined {
  const attribute = span.attributes[key];
  return attribute?.type === 'string' ? attribute.value : undefined;
}

// The tests load the same page at the same time, and the page of the cookie test throws an error. So the tests that
// check a pageload span tell theirs apart by the query string.
export function isPageloadSpan(span: SerializedStreamedSpan, search: string): boolean {
  return getSpanOp(span) === 'pageload' && span.is_segment && !!getStringAttribute(span, URL_FULL)?.endsWith(search);
}
