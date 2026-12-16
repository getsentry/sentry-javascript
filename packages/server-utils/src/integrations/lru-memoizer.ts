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
 * Keeps the right Sentry context in callbacks of `lru-memoizer` (>=2.1.0 <4), so errors and spans are linked to the
 * request that caused them. Doesn't create spans. Requires the Sentry runtime hook (`--import`) or a Sentry bundler
 * plugin.
 */
export const lruMemoizerIntegration = /* @__PURE__ */ defineIntegration(_lruMemoizerIntegration);
