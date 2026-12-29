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
      invokeOrchestrionInstrumentation(client, mcpClientModuleNames, subscribe, [], {
        requiresTracingChannelBinding: false,
      });
    },
  };
}) satisfies IntegrationFn;

function subscribe(): void {
  for (const channel of [CHANNELS.MCP_CLIENT_V2_CONSTRUCTOR, CHANNELS.MCP_CLIENT_V1_CONSTRUCTOR]) {
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(channel).end.subscribe(message => {
      safeChannelCallback(() => {
        const { self } = message as OrchestrionChannelContext;
        if (self) {
          wrapMcpClientWithSentry(self);
        }
      });
    });
  }
}

/**
 * Adds tracing for requests sent by MCP clients (`@modelcontextprotocol/client` >=2.0.0 <3,
 * `@modelcontextprotocol/sdk` >=1.9.0 <2), and continues their traces in MCP servers instrumented with Sentry.
 */
export const mcpClientIntegration = /* @__PURE__ */ defineIntegration(_mcpClientIntegration);
