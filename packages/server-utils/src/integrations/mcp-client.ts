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
      // The wrap only patches the new instance; its spans start later, from the patched transport.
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
 * Auto-instruments `@modelcontextprotocol/sdk` (v1) `Client` instances:
 * outgoing requests get `mcp.client` spans and carry the trace context to the MCP server in `params._meta`.
 * Enabled by default. Requires the runtime hook or a bundler plugin (orchestrion) to inject the constructor channel.
 */
export const mcpClientIntegration = /* @__PURE__ */ defineIntegration(_mcpClientIntegration);
