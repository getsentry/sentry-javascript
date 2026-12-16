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
 * Bundler-only SDKs such as `@sentry/cloudflare` install the one subscriber registered for each
 * instrumented module, and `@modelcontextprotocol/sdk` ships both the MCP server and client.
 */
export const mcpServerAndClientIntegration = /* @__PURE__ */ defineIntegration(_mcpServerAndClientIntegration);
