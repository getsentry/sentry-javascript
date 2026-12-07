import { consoleSandbox } from '@sentry/core';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const _elementTimingIntegrationShim = (() => {
  consoleSandbox(() => {
    console.warn('You are using elementTimingIntegration() even though this bundle does not include element timing.');
  });

  return {
    name: 'ElementTiming',
  };
}) satisfies IntegrationFn;

/**
 * This is a shim for the ElementTiming integration.
 * It is needed in order for the CDN bundles to continue working when users add/remove metrics
 * from it, without changing their config. This is necessary for the loader mechanism.
 */
export const elementTimingIntegrationShim: DefinedIntegration<typeof _elementTimingIntegrationShim> =
  _elementTimingIntegrationShim;
