import { consoleSandbox } from '@sentry/core';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const _spanStreamingIntegrationShim = (() => {
  consoleSandbox(() => {
    console.warn('You are using spanStreamingIntegration() even though this bundle does not include tracing.');
  });

  return {
    name: 'SpanStreaming',
  };
}) satisfies IntegrationFn;

/**
 * This is a shim for the SpanStreaming integration.
 * It is needed in order for the CDN bundles to continue working when users add/remove span streaming
 * from it, without changing their config. This is necessary for the loader mechanism.
 */
export const spanStreamingIntegrationShim: DefinedIntegration<typeof _spanStreamingIntegrationShim> =
  _spanStreamingIntegrationShim;
