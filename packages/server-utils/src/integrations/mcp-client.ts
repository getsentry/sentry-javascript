import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import { wrapMcpClientWithSentry } from '@sentry/core/server';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { CHANNELS } from '../orchestrion/channels';
import { mcpClientModuleNames } from '../orchestrion/config/mcp-client';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import { safeChannelCallback } from '../tracing-channel';

const INTEGRATION_NAME = 'McpClient';

const _mcpClientIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      // `wrapMcpClientWithSentry` only patches the new instance; its spans start later, per request.
      invokeOrchestrionInstrumentation(client, mcpClientModuleNames, subscribe, [], {
        requiresTracingChannelBinding: false,
      });
    },
  };
}) satisfies IntegrationFn;

function subscribe(): void {
  diagnosticsChannel
    .tracingChannel<OrchestrionChannelContext>(CHANNELS.MCP_CLIENT_V1_CONSTRUCTOR)
    .end.subscribe(message => {
      safeChannelCallback(() => {
        const { self } = message as OrchestrionChannelContext;
        if (self) {
          wrapMcpClientWithSentry(self);
        }
      });
    });
}

/**
 * Auto-instruments `Client` instances of `@modelcontextprotocol/sdk` (v1). Each request gets an `mcp.client` span,
 * and the trace is passed to the server in `params._meta`. Enabled by default. Requires the runtime hook or a bundler
 * plugin (orchestrion) to inject the constructor channel.
 */
export const mcpClientIntegration = /* @__PURE__ */ defineIntegration(_mcpClientIntegration);
