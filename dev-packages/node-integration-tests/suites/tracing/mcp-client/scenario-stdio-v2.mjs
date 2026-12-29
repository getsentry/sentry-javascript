import * as Sentry from '@sentry/node';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

async function runServer() {
  const server = new McpServer({ name: 'Echo', version: '1.0.0' });
  server.registerTool('echo', {}, async () => ({ content: [{ type: 'text', text: 'Tool echo' }] }));
  await server.connect(new StdioServerTransport());
}

async function runClient() {
  const client = new Client({ name: 'test-client', version: '1.0.0' });

  // Spawns this file again as the server, with the same `--import` flags.
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [...process.execArgv, process.argv[1], 'server'],
      env: { SENTRY_DSN: process.env.SENTRY_DSN },
    }),
  );

  await Sentry.startSpan({ name: 'agent run' }, async () => {
    await client.callTool({ name: 'echo', arguments: {} });
  });

  await client.close();
}

if (process.argv[2] === 'server') {
  runServer();
} else {
  runClient();
}
