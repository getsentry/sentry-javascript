import { Mistral } from '@mistralai/mistralai';
import * as Sentry from '@sentry/node';
import express from 'express';
import {
  openAiChatCompletion,
  openAiChatCompletionChunks,
  startMockServer,
  streamSseEvents,
  openAiEmbeddings,
} from '@sentry-internal/node-integration-tests';
import { z } from 'zod';

async function run_chat() {
  function startMockApi() {
    const app = express();
    app.use(express.json());

    app.post('/v1/chat/completions', (req, res) => {
      const { model, stream } = req.body;

      // error-model returns 404 (not retried by the SDK) so the span records an error
      if (model === 'error-model') {
        res.status(404).set('x-request-id', 'mock-request-123').end('Model not found');
        return;
      }

      if (stream) {
        streamSseEvents(res, openAiChatCompletionChunks(model, { content: 'Hello from Mistral streaming!' }), {
          done: true,
        });
      } else {
        res.send(openAiChatCompletion(model, { content: 'Hello from Mistral mock!' }));
      }
    });

    return startMockServer(app);
  }

  async function run() {
    const server = await startMockApi();

    await Sentry.startSpan({ op: 'function', name: 'chat' }, async () => {
      const client = new Mistral({
        apiKey: 'mock-api-key',
        serverURL: server.url,
      });

      await client.chat.complete({
        model: 'mistral-small-latest',
        messages: [
          { role: 'system', content: 'You are a helpful assistant.' },
          { role: 'user', content: 'What is the capital of France?' },
        ],
        temperature: 0.7,
        maxTokens: 100,
      });

      try {
        await client.chat.complete({
          model: 'error-model',
          messages: [{ role: 'user', content: 'This will fail' }],
        });
      } catch {
        // expected
      }

      const stream = await client.chat.stream({
        model: 'mistral-large-latest',
        messages: [{ role: 'user', content: 'Tell me about streaming' }],
        temperature: 0.8,
      });

      for await (const event of stream) {
        void event;
      }
    });

    await Sentry.flush(2000);
    server.close();
  }
  await run();
}

async function run_embeddings() {
  function startMockApi() {
    const app = express();
    app.use(express.json());

    app.post('/v1/embeddings', (req, res) => {
      const { model, inputs } = req.body;

      if (model === 'error-model') {
        res.status(404).set('x-request-id', 'mock-request-123').end('Model not found');
        return;
      }

      // Distinct id per call shape so tests can target the single-input span unambiguously.
      res.send(openAiEmbeddings(model, { id: Array.isArray(inputs) ? 'embd-mock-multi' : 'embd-mock123' }));
    });

    return startMockServer(app);
  }

  async function run() {
    const server = await startMockApi();

    await Sentry.startSpan({ op: 'function', name: 'embeddings' }, async () => {
      const client = new Mistral({
        apiKey: 'mock-api-key',
        serverURL: server.url,
      });

      await client.embeddings.create({
        model: 'mistral-embed',
        inputs: 'Embedding test!',
      });

      try {
        await client.embeddings.create({
          model: 'error-model',
          inputs: 'Error embedding test!',
        });
      } catch {
        // expected
      }

      await client.embeddings.create({
        model: 'mistral-embed',
        inputs: ['First input text', 'Second input text'],
      });
    });

    await Sentry.flush(2000);
    server.close();
  }
  await run();
}

async function run_agents() {
  function startMockApi() {
    const app = express();
    app.use(express.json());

    app.post('/v1/agents/completions', (req, res) => {
      const { agent_id: agentId, stream } = req.body;

      if (agentId === 'error-agent') {
        res.status(404).set('x-request-id', 'mock-request-123').end('Agent not found');
        return;
      }

      if (stream) {
        const chunks = openAiChatCompletionChunks('mistral-large-latest', {
          id: 'agentcmpl-stream-123',
          content: 'Hello from Mistral agent streaming!',
        });
        streamSseEvents(res, chunks, { done: true });
      } else {
        res.send(
          openAiChatCompletion('mistral-large-latest', {
            id: 'agentcmpl-mock123',
            content: 'Hello from Mistral agent!',
          }),
        );
      }
    });

    return startMockServer(app);
  }

  async function run() {
    const server = await startMockApi();

    await Sentry.startSpan({ op: 'function', name: 'agents' }, async () => {
      const client = new Mistral({
        apiKey: 'mock-api-key',
        serverURL: server.url,
      });

      await client.agents.complete({
        agentId: 'ag-mock-123',
        messages: [{ role: 'user', content: 'Who is the best French painter?' }],
      });

      const stream = await client.agents.stream({
        agentId: 'ag-mock-123',
        messages: [{ role: 'user', content: 'Tell me about streaming' }],
      });

      for await (const event of stream) {
        void event;
      }
    });

    await Sentry.flush(2000);
    server.close();
  }
  await run();
}

async function run_parse() {
  // `chat.parse` and `chat.parseStream` are the structured-output entry points. They call the
  // underlying request functions directly rather than `this.complete` / `this.stream`, so they need
  // their own orchestrion entries — and cannot produce a duplicate span from the sibling method.
  function startMockApi() {
    const app = express();
    app.use(express.json());

    app.post('/v1/chat/completions', (req, res) => {
      const { model, stream } = req.body;

      if (stream) {
        const chunks = openAiChatCompletionChunks(model, {
          id: 'chatcmpl-parse-stream-123',
          content: '{"city":"Paris"}',
          usage: { prompt_tokens: 4, completion_tokens: 6 },
        });
        streamSseEvents(res, chunks, { done: true });
        return;
      }

      res.send(
        openAiChatCompletion(model, {
          id: 'chatcmpl-parse-123',
          content: '{"city":"Paris"}',
          usage: { prompt_tokens: 5, completion_tokens: 7 },
        }),
      );
    });

    return startMockServer(app);
  }

  async function run() {
    const server = await startMockApi();

    await Sentry.startSpan({ op: 'function', name: 'parse' }, async () => {
      const client = new Mistral({
        apiKey: 'mock-api-key',
        serverURL: server.url,
      });

      const responseFormat = z.object({ city: z.string() });

      await client.chat.parse({
        model: 'mistral-small-latest',
        messages: [{ role: 'user', content: 'Which city?' }],
        responseFormat,
      });

      const stream = await client.chat.parseStream({
        model: 'mistral-large-latest',
        messages: [{ role: 'user', content: 'Which city?' }],
        responseFormat,
      });

      for await (const event of stream) {
        void event;
      }
    });

    await Sentry.flush(2000);
    server.close();
  }
  await run();
}

async function run_tools() {
  const weatherTool = {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get the current weather for a city',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
      },
    },
  };

  function startMockApi() {
    const app = express();
    app.use(express.json());

    app.post('/v1/chat/completions', (req, res) => {
      const { model, stream } = req.body;

      if (stream) {
        // Tool call streamed across chunks — the argument string arrives fragmented.
        const toolCall = frag => [
          { index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: frag } },
        ];
        const chunks = [
          {
            id: 'chatcmpl-tools-stream-123',
            object: 'chat.completion.chunk',
            created: 1677652300,
            model,
            choices: [{ index: 0, delta: { role: 'assistant', tool_calls: toolCall('') }, finish_reason: null }],
          },
          {
            id: 'chatcmpl-tools-stream-123',
            object: 'chat.completion.chunk',
            created: 1677652300,
            model,
            choices: [{ index: 0, delta: { tool_calls: toolCall('{"city":') }, finish_reason: null }],
          },
          {
            id: 'chatcmpl-tools-stream-123',
            object: 'chat.completion.chunk',
            created: 1677652300,
            model,
            choices: [{ index: 0, delta: { tool_calls: toolCall('"Paris"}') }, finish_reason: null }],
          },
          {
            id: 'chatcmpl-tools-stream-123',
            object: 'chat.completion.chunk',
            created: 1677652300,
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
          },
        ];

        streamSseEvents(res, chunks, { done: true });
      } else {
        res.send(
          openAiChatCompletion(model, {
            id: 'chatcmpl-tools-123',
            content: '',
            toolCalls: [
              { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 8 },
          }),
        );
      }
    });

    return startMockServer(app);
  }

  async function run() {
    const server = await startMockApi();

    await Sentry.startSpan({ op: 'function', name: 'tools' }, async () => {
      const client = new Mistral({
        apiKey: 'mock-api-key',
        serverURL: server.url,
      });

      await client.chat.complete({
        model: 'mistral-small-latest',
        messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
        tools: [weatherTool],
      });

      const stream = await client.chat.stream({
        model: 'mistral-small-latest',
        messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
        tools: [weatherTool],
      });

      for await (const event of stream) {
        void event;
      }
    });

    await Sentry.flush(2000);
    server.close();
  }
  await run();
}

async function runScenarios() {
  const scenarios = {
    chat: run_chat,
    embeddings: run_embeddings,
    agents: run_agents,
    parse: run_parse,
    tools: run_tools,
  };
  for (const name of process.env.MISTRAL_SCENARIOS.split(',')) {
    await Sentry.startNewTrace(() => scenarios[name]());
  }
}
runScenarios();
