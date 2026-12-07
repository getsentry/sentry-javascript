import { registerServerBuildGlobal } from '../serverBuild';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const INTEGRATION_NAME = 'ReactRouterServer' as const;

const _reactRouterServerIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    setupOnce() {
      // Register global for Vite plugin ServerBuild capture (used for middleware name resolution).
      registerServerBuildGlobal();
    },
  };
}) satisfies IntegrationFn;

/**
 * Integration capturing tracing data for React Router server functions.
 */
export const reactRouterServerIntegration: DefinedIntegration<typeof _reactRouterServerIntegration> =
  _reactRouterServerIntegration;
