import { consoleSandbox, isBrowser } from '@sentry/core';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const _statsigIntegrationShim = ((options?: unknown) => {
  if (!isBrowser()) {
    consoleSandbox(() => {
      console.warn('The statsigIntegration() can only be used in the browser.');
    });
  }

  return {
    name: 'Statsig' as const,
    _options: options,
  };
}) satisfies IntegrationFn;

/**
 * This is a shim for the Statsig integration.
 * We need this in order to not throw runtime errors when accidentally importing this on the server through a meta framework like Next.js.
 */
export const statsigIntegrationShim: DefinedIntegration<typeof _statsigIntegrationShim> = _statsigIntegrationShim;
