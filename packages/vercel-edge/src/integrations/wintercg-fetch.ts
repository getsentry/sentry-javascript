import { createFetchIntegration } from '@sentry/core';

/**
 * Traces outgoing `fetch` requests, records breadcrumbs for them, and attaches trace propagation headers.
 */
export const winterCGFetchIntegration = createFetchIntegration({
  name: 'WinterCGFetch',
  spanOrigin: 'auto.http.fetch',
});
