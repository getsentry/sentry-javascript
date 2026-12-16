import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import { mcpClientIntegration } from './mcp-client';
import { mcpServerIntegration } from './mcp-server';

const INTEGRATION_NAME = 'Mcp';

const _mcpIntegration = (() => {
  const server = mcpServerIntegration();
  const client = mcpClientIntegration();
  return {
    name: INTEGRATION_NAME,
    setup(sentryClient) {
      server.setup?.(sentryClient);
      client.setup?.(sentryClient);
    },
  };
}) satisfies IntegrationFn;

/**
 * Sets up both `mcpServerIntegration` and `mcpClientIntegration`.
 *
 * Bundler-only SDKs such as `@sentry/cloudflare` install the one subscriber registered for each
 * instrumented module, and `@modelcontextprotocol/sdk` ships both the MCP server and client.
 */
export const mcpIntegration = /* @__PURE__ */ defineIntegration(_mcpIntegration);
