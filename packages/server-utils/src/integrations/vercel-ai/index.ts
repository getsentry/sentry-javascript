import type { DefinedIntegration } from '@sentry/core';
import { waitForTracingChannelBinding, type IntegrationFn } from '@sentry/core';
import { subscribeVercelAiTracingChannel, type VercelAiChannelOptions } from './vercel-ai-dc-subscriber';
import { registerVercelAiToolTelemetry } from './vercel-ai-tool-telemetry';
import * as dc from '../../utils/diagnosticsChannel';
import { invokeOrchestrionInstrumentation } from '../../orchestrion/instrumentation';
import { vercelAiModuleNames } from '../../orchestrion/config/vercel-ai';
import { subscribeVercelAiOrchestrionChannels } from './vercel-ai-orchestrion-subscriber';

/** Options for the Vercel AI integration. */
export type VercelAiOptions = VercelAiChannelOptions;

const _vercelAIIntegration = ((options: VercelAiOptions = {}) => {
  return {
    name: 'VercelAI' as const,
    _options: options,
    setupOnce() {
      // Bail if this is not available
      if (!dc.tracingChannel) {
        return;
      }

      // Subscribe to the `ai` SDK's native telemetry tracing channel (ai >= 7).
      // This is a no-op on versions that don't publish to the channel, so it is always safe to call.
      waitForTracingChannelBinding(() => {
        subscribeVercelAiTracingChannel(dc.tracingChannel, options);
      });
      registerVercelAiToolTelemetry();
    },
    setup(client) {
      invokeOrchestrionInstrumentation(client, vercelAiModuleNames, instrumentVercelAiOrchestrion, [options]);
    },
  };
}) satisfies IntegrationFn;

/**
 * Auto-instrument the `ai` SDK. Supported are:
 * - v7 via native `ai:telemetry` tracing channel
 * - v4, v5 & v6 via the injected `orchestrion:ai:*` channels
 */
export const vercelAIIntegration: DefinedIntegration<typeof _vercelAIIntegration> = _vercelAIIntegration;

function instrumentVercelAiOrchestrion(options: VercelAiOptions): void {
  subscribeVercelAiOrchestrionChannels(dc.tracingChannel, options);
}
