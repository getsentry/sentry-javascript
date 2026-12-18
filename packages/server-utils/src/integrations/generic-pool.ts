import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import { SENTRY_OP, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import type { IntegrationFn } from '@sentry/core';
import { defineIntegration, startInactiveSpan } from '@sentry/core';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { CHANNELS } from '../orchestrion/channels';
import { genericPoolModuleNames } from '../orchestrion/config/generic-pool';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import { bindTracingChannelToSpan } from '../tracing-channel';

// Same name as the OTel integration by design — when enabled, the OTel
// 'GenericPool' integration is omitted from the default set.
const INTEGRATION_NAME = 'GenericPool' as const;

const _genericPoolIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, genericPoolModuleNames, instrumentGenericPool, []);
    },
  };
}) satisfies IntegrationFn;

/**
 * Adds tracing for acquiring resources from a `generic-pool` pool (>=2.4.0 <4). Requires the Sentry runtime hook
 * (`--import`) or a Sentry bundler plugin.
 */
export const genericPoolIntegration = /* @__PURE__ */ defineIntegration(_genericPoolIntegration);

function instrumentGenericPool(): void {
  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.GENERIC_POOL_ACQUIRE),
    () =>
      startInactiveSpan({
        name: 'generic-pool.acquire',
        attributes: {
          [SENTRY_OP]: DB,
          [SENTRY_ORIGIN]: 'auto.db.generic_pool',
        },
      }),
  );
}
