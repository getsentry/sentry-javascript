import * as Sentry from '@sentry/node';
import express from 'express';
import OpenAI from 'openai';
import {
  openAiChatCompletion,
  openAiChatCompletionChunks,
  startMockServer,
  streamSseEvents,
} from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/openai/chat/completions', (req, res) => {
    const { model, stream } = req.body;
    if (stream) {
      streamSseEvents(res, openAiChatCompletionChunks(model), { done: true });
    } else {
      res.send(openAiChatCompletion(model));
    }
  });

  return startMockServer(app);
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new OpenAI({ baseURL: `${server.url}/openai`, apiKey: 'mock-api-key' });
    const messages = [{ role: 'user', content: 'Hello' }];

    await client.chat.completions.create({ model: 'gpt-create', messages });

    const stream = await client.chat.completions.create({ model: 'gpt-stream', messages, stream: true });
    for await (const _ of stream) {
      // consume
    }
  });

  server.close();
}

run();
