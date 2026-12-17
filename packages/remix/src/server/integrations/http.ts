import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import { httpIntegration as originalHttpIntegration } from '@sentry/node';

type HttpOptions = Parameters<typeof originalHttpIntegration>[0];

const _httpIntegration = ((options: HttpOptions = {}) => {
  return originalHttpIntegration({
    ...options,
    // We disable incoming request spans here, because otherwise we'd end up with duplicate spans.
    disableIncomingRequestSpans: true,
  });
}) satisfies IntegrationFn;

/**
 * Traces outgoing HTTP requests made with `node:http` and `node:https`, records breadcrumbs for them, and keeps each
 * incoming request in its own scope.
 *
 * This is central to using the SDK on the server: without it, request context isolation does not work as expected,
 * and data from concurrent requests can end up on the wrong events.
 */
export const httpIntegration: typeof _httpIntegration = defineIntegration(_httpIntegration);
