import { consoleSandbox } from '@sentry/core';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const _browserTracingIntegrationShim = ((options?: unknown) => {
  consoleSandbox(() => {
    console.warn('You are using browserTracingIntegration() even though this bundle does not include tracing.');
  });

  return {
    name: 'BrowserTracing',
    _options: options,
  };
}) satisfies IntegrationFn;

/**
 * This is a shim for the BrowserTracing integration.
 * It is needed in order for the CDN bundles to continue working when users add/remove tracing
 * from it, without changing their config. This is necessary for the loader mechanism.
 */
export const browserTracingIntegrationShim: DefinedIntegration<typeof _browserTracingIntegrationShim> =
  _browserTracingIntegrationShim;
