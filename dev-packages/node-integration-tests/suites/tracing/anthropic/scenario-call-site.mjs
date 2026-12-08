import Anthropic from '@anthropic-ai/sdk';
import * as Sentry from '@sentry/node';
import express from 'express';
import {
  anthropicMessage,
  anthropicMessageStream,
  startMockServer,
  streamSseEvents,
} from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/anthropic/v1/messages', (req, res) => {
    if (req.body.stream) {
      streamSseEvents(res, anthropicMessageStream(req.body.model, { id: 'msg_stream' }), { eventNames: true });
      return;
    }
    res.send(anthropicMessage(req.body.model, { id: 'msg_request' }));
  });

  return startMockServer(app);
}

const messages = [{ role: 'user', content: 'What is the capital of France?' }];

async function askClaude(client) {
  return client.messages.create({ model: 'claude-3-haiku-20240307', max_tokens: 100, messages });
}

async function startClaudeStream(client) {
  return client.messages.create({ model: 'claude-3-haiku-20240307', max_tokens: 100, messages, stream: true });
}

async function consumeStream(stream) {
  for await (const event of stream) {
    void event;
  }
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new Anthropic({ apiKey: 'mock-api-key', baseURL: `${server.url}/anthropic` });
    await askClaude(client);
    await consumeStream(await startClaudeStream(client));
  });

  server.close();
}

run();
