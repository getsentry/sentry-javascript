import { consoleSandbox, isBrowser } from '@sentry/core';
import { FAKE_FUNCTION } from './common';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const _launchDarklyIntegrationShim = ((_options?: unknown) => {
  if (!isBrowser()) {
    consoleSandbox(() => {
      console.warn('The launchDarklyIntegration() can only be used in the browser.');
    });
  }

  return {
    name: 'LaunchDarkly',
  };
}) satisfies IntegrationFn;

/**
 * This is a shim for the LaunchDarkly integration.
 * We need this in order to not throw runtime errors when accidentally importing this on the server through a meta framework like Next.js.
 */
export const launchDarklyIntegrationShim: DefinedIntegration<typeof _launchDarklyIntegrationShim> =
  _launchDarklyIntegrationShim;

/**
 * This is a shim for the LaunchDarkly flag used handler.
 */
export function buildLaunchDarklyFlagUsedHandlerShim(): unknown {
  if (!isBrowser()) {
    consoleSandbox(() => {
      console.warn('The buildLaunchDarklyFlagUsedHandler() can only be used in the browser.');
    });
  }

  return {
    name: 'sentry-flag-auditor',
    type: 'flag-used',
    synchronous: true,
    method: FAKE_FUNCTION,
  };
}
