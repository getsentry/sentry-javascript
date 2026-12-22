import * as Sentry from '@sentry/cloudflare';
import { addFeedbackTool } from '@sentry/mcp';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

const mcpHandler = createMcpHandler(() => {
  const server = Sentry.wrapMcpServerWithSentry(new McpServer({ name: 'mcp-server-v2', version: '2.0.0' }));

  server.registerTool('my-tool', { inputSchema: z.object({ message: z.string() }) }, async ({ message }) => ({
    content: [{ type: 'text' as const, text: `Tool my-tool: ${message}` }],
  }));
  addFeedbackTool(server);

  return server;
});

export default {
  async fetch(request) {
    return mcpHandler.fetch(request);
  },
} satisfies ExportedHandler;
