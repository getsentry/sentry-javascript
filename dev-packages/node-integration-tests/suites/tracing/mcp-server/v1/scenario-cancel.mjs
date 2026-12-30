import * as Sentry from '@sentry/node';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

// The transport stays open: closing it would also end the span.
async function cancelSlowToolCall(toolName, sessionId) {
  const server = new McpServer({ name: 'Echo', version: '1.0.0' });

  let markToolStarted;
  const toolStarted = new Promise(resolve => {
    markToolStarted = resolve;
  });

  server.registerTool(toolName, {}, async ({ signal }) => {
    markToolStarted();
    await new Promise(resolve => signal.addEventListener('abort', resolve));
    return { content: [{ type: 'text', text: 'Too late' }] };
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  serverTransport.sessionId = sessionId;
  const client = new Client({ name: 'test-client', version: '1.0.0' });

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const controller = new AbortController();
  const call = client.callTool({ name: toolName, arguments: {} }, undefined, { signal: controller.signal });
  await toolStarted;
  controller.abort('user_requested');
  await call.catch(() => undefined);
}

async function run() {
  await cancelSlowToolCall('slow-stateless', undefined);
  await cancelSlowToolCall('slow-stateful', 'session-1');

  await Sentry.flush();
  process.exit(0);
}

run();
