import { defineIntegration, waitForTracingChannelBinding, type IntegrationFn } from '@sentry/core';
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
 * Adds tracing for the Vercel AI SDK (`ai` >=4 <8). Versions before 7 require the Sentry runtime hook (`--import`) or a
 * Sentry bundler plugin.
 */
export const vercelAIIntegration = /* @__PURE__ */ defineIntegration(_vercelAIIntegration);

function instrumentVercelAiOrchestrion(options: VercelAiOptions): void {
  subscribeVercelAiOrchestrionChannels(dc.tracingChannel, options);
}
