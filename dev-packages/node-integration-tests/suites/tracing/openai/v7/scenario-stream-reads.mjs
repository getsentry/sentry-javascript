import * as Sentry from '@sentry/node';
import express from 'express';
import OpenAI from 'openai';
import { openAiChatCompletionChunks, startMockServer, streamSseEvents } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/openai/chat/completions', (req, res) => {
    streamSseEvents(res, openAiChatCompletionChunks(req.body.model), { done: true });
  });

  app.post('/openai/responses', (req, res) => {
    const response = { id: 'resp_stream_456', object: 'response', created_at: 1677652310, model: req.body.model };
    streamSseEvents(
      res,
      [
        { type: 'response.created', response: { ...response, status: 'in_progress' } },
        { type: 'response.output_text.delta', delta: 'Streamed', response },
        {
          type: 'response.completed',
          response: {
            ...response,
            status: 'completed',
            usage: { input_tokens: 6, output_tokens: 10, total_tokens: 16 },
          },
        },
      ],
      { done: true },
    );
  });

  return startMockServer(app);
}

async function drain(iterable) {
  for await (const chunk of iterable) {
    void chunk;
  }
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new OpenAI({ baseURL: `${server.url}/openai`, apiKey: 'mock-api-key' });
    const createChat = () =>
      client.chat.completions.create({ model: 'gpt-4', messages: [{ role: 'user', content: 'Hi' }], stream: true });

    const [left, right] = (await createChat()).tee();
    await drain(left);
    await drain(right);

    const responses = await client.responses.create({ model: 'gpt-4', input: 'Hi', stream: true });
    await drain(responses.toReadableStream());

    const consumed = await createChat();
    await drain(consumed);
    const secondRead = await drain(consumed).then(
      () => 'resolved',
      () => 'threw',
    );
    if (secondRead !== 'threw') {
      throw new Error('Reading a consumed stream a second time should throw');
    }
  });

  server.close();
}

run();
