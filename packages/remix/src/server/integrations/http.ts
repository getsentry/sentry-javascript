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
 * Traces incoming and outgoing HTTP requests made with `node:http` and `node:https`, records breadcrumbs for
 * outgoing requests, and keeps each incoming request in its own scope.
 */
export const httpIntegration: typeof _httpIntegration = defineIntegration(_httpIntegration);
