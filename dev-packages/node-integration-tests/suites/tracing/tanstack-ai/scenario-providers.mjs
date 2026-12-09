import * as Sentry from '@sentry/node';
import { openAiChatCompletion, startMockServer } from '@sentry-internal/node-integration-tests';
import { chat, toolDefinition } from '@tanstack/ai';
import { FakeTextAdapter } from '@tanstack/ai/testing';
import express from 'express';
import OpenAI from 'openai';

const app = express();
app.use(express.json());
app.post('/openai/chat/completions', (req, res) => {
  res.send(openAiChatCompletion(req.body.model));
});
const server = await startMockServer(app);
const client = new OpenAI({ baseURL: `${server.url}/openai`, apiKey: 'mock-api-key' });

// An adapter that sends its request with a provider SDK, like the adapters of `@tanstack/ai-openai`.
class OpenAIBackedAdapter extends FakeTextAdapter {
  async *chatStream(options) {
    await client.chat.completions.create({ model: 'adapter-model', messages: [{ role: 'user', content: 'Hi' }] });
    yield* super.chatStream(options);
  }

  // Like the OpenAI Responses and Gemini adapters, which stream the structured output.
  async *structuredOutputStream(options) {
    await client.chat.completions.create({ model: 'structured-model', messages: [{ role: 'user', content: 'Hi' }] });
    const { data, rawText } = await this.structuredOutput(options);
    const { threadId, model } = options.chatOptions;
    yield { type: 'RUN_STARTED', runId: 'run-structured', threadId, model, timestamp: Date.now() };
    yield {
      type: 'CUSTOM',
      name: 'structured-output.complete',
      value: { object: data, raw: rawText },
      timestamp: Date.now(),
    };
    yield {
      type: 'RUN_FINISHED',
      runId: 'run-structured',
      threadId,
      model,
      finishReason: 'stop',
      timestamp: Date.now(),
    };
  }
}

const getWeather = toolDefinition({
  name: 'get_weather',
  description: 'Get the current weather for a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
}).server(async ({ city }) => {
  await Sentry.startSpan({ name: 'weather-lookup' }, async () => {
    await client.chat.completions.create({ model: 'tool-model', messages: [{ role: 'user', content: city }] });
  });
  return { city, temperature: 21 };
});

const adapter = new OpenAIBackedAdapter('fake-model', {});
adapter.setResponses([
  { text: 'Let me check.', toolCalls: [{ id: 'call_1', name: 'get_weather', input: { city: 'Kyoto' } }] },
  { text: 'It is 21 degrees in Kyoto.' },
]);

await Sentry.startSpan({ name: 'main' }, async () => {
  await chat({
    adapter,
    threadId: 'thread-providers',
    messages: [{ role: 'user', content: 'What is the weather in Kyoto?' }],
    tools: [getWeather],
    stream: false,
  });

  const structured = new OpenAIBackedAdapter('fake-model', {});
  structured.setResponses([{ text: '{"city":"Kyoto"}' }]);
  for await (const _chunk of chat({
    adapter: structured,
    threadId: 'thread-providers-structured',
    messages: [{ role: 'user', content: 'Which city?' }],
    outputSchema: { type: 'object', properties: { city: { type: 'string' } } },
    stream: true,
  })) {
    // Read the stream to the end.
  }
});

server.close();
