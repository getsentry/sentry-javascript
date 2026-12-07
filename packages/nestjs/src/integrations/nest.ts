import { SDK_VERSION } from '@sentry/core';
import type { NestCronMonitoringOptions } from './cron-monitoring';
import { setCronMonitoringOptions } from './cron-monitoring';
import { subscribeToNestChannels } from './orchestrion-subscriber';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const INTEGRATION_NAME = 'Nest' as const;
const SDK_NAME = 'sentry.javascript.nestjs';

export type NestIntegrationOptions = NestCronMonitoringOptions;

const _nestIntegration = ((options: NestIntegrationOptions = {}) => {
  return {
    name: INTEGRATION_NAME,
    _options: options,
    setupOnce() {
      subscribeToNestChannels();
    },
    setup(client) {
      setCronMonitoringOptions(client, options);

      // On Bun, Deno and Cloudflare, the runtime's SDK inits the client and this integration is
      // added to it. The runtime SDK stays in `packages`.
      const sdk = client.getOptions()._metadata?.sdk;
      if (sdk && sdk.name !== SDK_NAME) {
        sdk.name = SDK_NAME;
        sdk.packages = [{ name: 'npm:@sentry/nestjs', version: SDK_VERSION }, ...(sdk.packages || [])];
      }
    },
  };
}) satisfies IntegrationFn;

/**
 * Integration capturing tracing data for NestJS.
 */
export const nestIntegration: DefinedIntegration<typeof _nestIntegration> = _nestIntegration;
