import { tracingChannel } from 'node:diagnostics_channel';
import { GLOBAL_OBJ } from '@sentry/core';
import { afterEach, describe, expect, it } from 'vitest';
import { mcpIntegration } from '../../src/integrations/mcp';
import { CHANNELS } from '../../src/orchestrion/channels';
import { getDefaultTestClientOptions, TestClient } from '../mocks/client';

describe('mcpIntegration', () => {
  afterEach(() => {
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
  });

  it('subscribes to both the MCP server and client constructor channels', () => {
    GLOBAL_OBJ.__SENTRY_ORCHESTRION__ = { bundler: new Set(['@modelcontextprotocol/sdk']) };
    const client = new TestClient(getDefaultTestClientOptions());

    mcpIntegration().setup?.(client);

    expect(tracingChannel(CHANNELS.MCP_SERVER_V1_CONSTRUCTOR).end.hasSubscribers).toBe(true);
    expect(tracingChannel(CHANNELS.MCP_CLIENT_V1_CONSTRUCTOR).end.hasSubscribers).toBe(true);
  });
});
