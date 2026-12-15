import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { CHANNELS } from '../orchestrion/channels';
import { bindTracingChannelToSpan } from '../tracing-channel';
import { lruMemoizerModuleNames } from '../orchestrion/config/lru-memoizer';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';

// Same name as the OTel integration by design — when enabled, the OTel
// 'LruMemoizer' integration is omitted from the default set.
const INTEGRATION_NAME = 'LruMemoizer' as const;

const _lruMemoizerIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, lruMemoizerModuleNames, instrumentLruMemoizer, []);
    },
  };
}) satisfies IntegrationFn;

function instrumentLruMemoizer(): void {
  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.LRU_MEMOIZER_LOAD),
    // We only want the helper's caller-context restore for the callback lru-memoizer fires from a detached `setImmediate`.
    () => undefined,
  );
}

/**
 * Diagnostics-channel-based lru-memoizer integration. Subscribes to
 * `orchestrion:lru-memoizer:load` (injected into `lru-memoizer/lib/async.js`'s
 * `memoizedFunction`). Creates no spans; only re-runs the memoized callback with the
 * caller's scope. Requires the Sentry runtime hook or bundler plugin.
 */
export const lruMemoizerIntegration = /* @__PURE__ */ defineIntegration(_lruMemoizerIntegration);
