import * as Sentry from '@sentry/node';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const server = new McpServer({ name: 'Echo', version: '1.0.0' });

let markToolStarted;
const toolStarted = new Promise(resolve => {
  markToolStarted = resolve;
});

server.registerTool('slow', {}, async ({ signal }) => {
  markToolStarted();
  await new Promise(resolve => signal.addEventListener('abort', resolve));
  return { content: [{ type: 'text', text: 'Too late' }] };
});

async function run() {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const controller = new AbortController();
  const call = client.callTool({ name: 'slow', arguments: {} }, undefined, { signal: controller.signal });
  await toolStarted;
  controller.abort('user_requested');
  await call.catch(() => undefined);
  await new Promise(resolve => setTimeout(resolve, 50));

  // The transport stays open: closing it would also end the span.
  await Sentry.flush();
  process.exit(0);
}

run();
