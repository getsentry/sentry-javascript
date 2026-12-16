import * as Sentry from '@sentry/node';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const server = new McpServer({ name: 'Echo', version: '1.0.0' });

server.registerTool('echo', {}, async () => ({ content: [{ type: 'text', text: 'Tool echo' }] }));

async function run() {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  // Intentionally NOT wrapped with `wrapMcpClientWithSentry`: the `mcpClient` integration
  // auto-instruments the `Client` constructor via orchestrion, so spans must appear anyway.
  const client = new Client({ name: 'test-client', version: '1.0.0' });

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  await Sentry.startSpan({ name: 'agent', op: 'test.agent' }, async () => {
    await client.listTools();
    await client.callTool({ name: 'echo', arguments: {} });
  });

  await client.close();
  await server.close();
}

run();
