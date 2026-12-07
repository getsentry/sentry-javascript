import { consoleSandbox } from '@sentry/core';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const _fetchStreamPerformanceIntegrationShim = (() => {
  consoleSandbox(() => {
    console.warn('You are using fetchStreamPerformanceIntegration() even though this bundle does not include tracing.');
  });

  return {
    name: 'FetchStreamPerformance',
  };
}) satisfies IntegrationFn;

/**
 * This is a shim for the FetchStreamPerformance integration.
 * It is needed in order for the CDN bundles to continue working when users add/remove this integration
 * from it, without changing their config. This is necessary for the loader mechanism.
 */
export const fetchStreamPerformanceIntegrationShim: DefinedIntegration<typeof _fetchStreamPerformanceIntegrationShim> =
  _fetchStreamPerformanceIntegrationShim;
