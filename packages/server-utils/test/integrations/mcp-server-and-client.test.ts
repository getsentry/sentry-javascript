import { tracingChannel } from 'node:diagnostics_channel';
import { GLOBAL_OBJ } from '@sentry/core';
import * as SentryCoreServer from '@sentry/core/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mcpServerAndClientIntegration } from '../../src/integrations/mcp-server-and-client';
import { mcpClientIntegration } from '../../src/integrations/mcp-client';
import { mcpServerIntegration } from '../../src/integrations/mcp-server';
import { CHANNELS } from '../../src/orchestrion/channels';
import { getDefaultTestClientOptions, TestClient } from '../mocks/client';

vi.mock('@sentry/core/server', async importOriginal => ({
  ...(await importOriginal<typeof SentryCoreServer>()),
  wrapMcpServerWithSentry: vi.fn(),
  wrapMcpClientWithSentry: vi.fn(),
}));

describe('mcpServerAndClientIntegration', () => {
  afterEach(() => {
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
  });

  it('wraps MCP servers and clients once, also next to mcpServerIntegration and mcpClientIntegration', () => {
    GLOBAL_OBJ.__SENTRY_ORCHESTRION__ = { bundler: new Set(['@modelcontextprotocol/sdk']) };
    const client = new TestClient(getDefaultTestClientOptions());

    for (const integration of [mcpServerAndClientIntegration(), mcpServerIntegration(), mcpClientIntegration()]) {
      integration.setup?.(client);
    }

    const server = {};
    const mcpClient = {};
    tracingChannel(CHANNELS.MCP_SERVER_V1_CONSTRUCTOR).end.publish({ self: server });
    tracingChannel(CHANNELS.MCP_CLIENT_V1_CONSTRUCTOR).end.publish({ self: mcpClient });

    expect(mcpServerAndClientIntegration().name).toBe('McpServerAndClient');
    expect(vi.mocked(SentryCoreServer.wrapMcpServerWithSentry).mock.calls).toEqual([[server]]);
    expect(vi.mocked(SentryCoreServer.wrapMcpClientWithSentry).mock.calls).toEqual([[mcpClient]]);
  });
});
