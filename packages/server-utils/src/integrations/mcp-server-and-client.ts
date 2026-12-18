import type { IntegrationFn } from '@sentry/core';
import { defineIntegration, extendIntegration } from '@sentry/core';
import { mcpClientIntegration } from './mcp-client';
import { mcpServerIntegration } from './mcp-server';

const INTEGRATION_NAME = 'McpServerAndClient';

const _mcpServerAndClientIntegration = (() => {
  return extendIntegration(extendIntegration(mcpServerIntegration(), { ...mcpClientIntegration() }), {
    name: INTEGRATION_NAME,
  });
}) satisfies IntegrationFn;

/**
 * Sets up both `mcpServerIntegration` and `mcpClientIntegration`.
 *
 * Not meant to be used directly, and SDKs should not re-export it. Bundler plugins inject it, because they
 * register one integration per instrumented package, and `@modelcontextprotocol/sdk` ships both the MCP
 * server and the MCP client.
 */
export const mcpServerAndClientIntegration = /* @__PURE__ */ defineIntegration(_mcpServerAndClientIntegration);
