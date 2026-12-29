import * as Sentry from '@sentry/node';
import express from 'express';
import OpenAI from 'openai';
import { openAiChatCompletion, openAiResponse, startMockServer } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/openai/chat/completions', (req, res) => {
    const { model } = req.body;

    res.send(
      openAiChatCompletion(model, {
        id: 'chatcmpl-system-test',
        content: 'Response',
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    );
  });

  app.post('/openai/responses', (req, res) => {
    res.send(
      openAiResponse(req.body.model, {
        id: 'resp_followup',
        text: 'Response',
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    );
  });

  return startMockServer(app);
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new OpenAI({
      baseURL: `${server.url}/openai`,
      apiKey: 'test-key',
    });

    await client.chat.completions.create({
      model: 'gpt-3.5-turbo',
      messages: [
        { role: 'system', content: 'You are a helpful assistant' },
        { role: 'user', content: 'Hello' },
      ],
    });

    // A follow-up Responses call takes `instructions` without `input`.
    await client.responses.create({ model: 'gpt-4o', instructions: 'Be brief', previous_response_id: 'resp_previous' });
  });

  server.close();
}

run();
