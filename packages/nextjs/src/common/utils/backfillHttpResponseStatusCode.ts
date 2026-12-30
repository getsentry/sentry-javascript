import { HTTP_RESPONSE_STATUS_CODE, HTTP_STATUS_CODE } from '@sentry/conventions/attributes';
import type { MutableRootSpan } from './liveRootSpanAdapter';

/**
 * Next.js' OTel instrumentation only sets the deprecated `http.status_code` attribute on its request
 * root spans. Backfill the modern `http.response.status_code` from it so downstream consumers that
 * rely on the current convention still see the status code.
 */
export function backfillHttpResponseStatusCode(span: MutableRootSpan): void {
  const attributes = span.getAttributes();
  // eslint-disable-next-line typescript/no-deprecated
  const legacyHttpStatusCode = attributes[HTTP_STATUS_CODE];

  if (attributes[HTTP_RESPONSE_STATUS_CODE] === undefined && typeof legacyHttpStatusCode === 'number') {
    span.setAttribute(HTTP_RESPONSE_STATUS_CODE, legacyHttpStatusCode);
  }
}
