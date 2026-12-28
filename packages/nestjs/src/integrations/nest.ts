import { defineIntegration, SDK_VERSION } from '@sentry/core';
import type { NestCronMonitoringOptions } from './cron-monitoring';
import { setCronMonitoringOptions } from './cron-monitoring';
import type { NestInstanceDiscoveryOptions } from './instance-discovery';
import { setInstanceDiscoveryOptions } from './instance-discovery';
import { subscribeToNestChannels } from './orchestrion-subscriber';

const INTEGRATION_NAME = 'Nest' as const;
const SDK_NAME = 'sentry.javascript.nestjs';

export type NestIntegrationOptions = NestCronMonitoringOptions & NestInstanceDiscoveryOptions;

/**
 * Adds tracing for NestJS apps (`@nestjs/core` v8–v12), including scheduled jobs (`@nestjs/schedule`), events
 * (`@nestjs/event-emitter`) and queues (`@nestjs/bullmq`).
 *
 * Also reports the errors in HTTP, GraphQL, WebSocket (`@nestjs/websockets` v8–v12) and microservice
 * (`@nestjs/microservices` v8–v12) handlers that no exception filter of the app handles, except Nest's own exceptions
 * (`HttpException`, `WsException`, `RpcException`, `IntrinsicException`) and errors with a 4xx response.
 */
export const nestIntegration = defineIntegration((options: NestIntegrationOptions = {}) => {
  return {
    name: INTEGRATION_NAME,
    setupOnce() {
      subscribeToNestChannels();
    },
    setup(client) {
      setCronMonitoringOptions(client, options);
      setInstanceDiscoveryOptions(client, options);

      // On Bun, Deno and Cloudflare, the runtime's SDK inits the client and this integration is
      // added to it. The runtime SDK stays in `packages`.
      const sdk = client.getOptions()._metadata?.sdk;
      if (sdk && sdk.name !== SDK_NAME) {
        sdk.name = SDK_NAME;
        sdk.packages = [{ name: 'npm:@sentry/nestjs', version: SDK_VERSION }, ...(sdk.packages || [])];
      }
    },
  };
});
