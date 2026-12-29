import {
  openAiChatCompletion,
  openAiChatCompletionChunks,
  startMockServer,
  streamSseEvents,
} from '@sentry-internal/node-integration-tests';
import * as Sentry from '@sentry/node';
import express from 'express';
import Groq from 'groq-sdk';

const app = express();
app.use(express.json());
app.post('/openai/v1/chat/completions', (req, res) => {
  const { model, stream } = req.body;
  if (stream) {
    streamSseEvents(res, openAiChatCompletionChunks(model, { content: 'Hello!' }), { done: true });
  } else {
    res.send(openAiChatCompletion(model, { content: 'Hello!' }));
  }
});

async function run() {
  const server = await startMockServer(app);
  const client = new Groq({ apiKey: 'mock-api-key', baseURL: server.url });
  const messages = [{ role: 'user', content: 'What is the capital of France?' }];

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    await client.chat.completions.create({ model: 'llama-3.3-70b-versatile', messages });

    const stream = await client.chat.completions.create({ model: 'llama-3.1-8b-instant', messages, stream: true });
    for await (const chunk of stream) {
      void chunk;
    }
  });

  server.close();
}

run();
