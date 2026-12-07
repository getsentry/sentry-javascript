import { consoleSandbox, isBrowser } from '@sentry/core';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const _unleashIntegrationShim = ((options?: unknown) => {
  if (!isBrowser()) {
    consoleSandbox(() => {
      console.warn('The unleashIntegration() can only be used in the browser.');
    });
  }

  return {
    name: 'Unleash' as const,
    _options: options,
  };
}) satisfies IntegrationFn;

/**
 * This is a shim for the Unleash integration.
 * We need this in order to not throw runtime errors when accidentally importing this on the server through a meta framework like Next.js.
 */
export const unleashIntegrationShim: DefinedIntegration<typeof _unleashIntegrationShim> = _unleashIntegrationShim;
