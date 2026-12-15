import { ChatAnthropic } from '@langchain/anthropic';
import * as Sentry from '@sentry/node';
import express from 'express';
import { anthropicMessage, startMockServer } from '@sentry-internal/node-integration-tests';
import { RunnableLambda, RunnableSequence } from '@langchain/core/runnables';

async function run_chat() {
  function startMockAnthropicServer() {
    const app = express();
    app.use(express.json());

    app.post('/v1/messages', (req, res) => {
      const model = req.body.model;

      if (model === 'error-model') {
        res
          .status(400)
          .set('request-id', 'mock-request-123')
          .json({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: 'Model not found',
            },
          });
        return;
      }

      // Simulate basic response
      res.json(anthropicMessage(model, { id: 'msg_test123', content: 'Mock response from Anthropic!' }));
    });

    return startMockServer(app);
  }

  async function run() {
    const server = await startMockAnthropicServer();
    const baseUrl = server.url;

    await Sentry.startSpan({ op: 'function', name: 'chat' }, async () => {
      // Test 1: Basic chat model invocation
      const model1 = new ChatAnthropic({
        model: 'claude-3-5-sonnet-20241022',
        temperature: 0.7,
        maxTokens: 100,
        apiKey: 'mock-api-key',
        clientOptions: {
          baseURL: baseUrl,
        },
      });

      await model1.invoke('Tell me a joke');

      // Test 2: Chat with different model
      const model2 = new ChatAnthropic({
        model: 'claude-3-opus-20240229',
        temperature: 0.9,
        topP: 0.95,
        maxTokens: 200,
        apiKey: 'mock-api-key',
        clientOptions: {
          baseURL: baseUrl,
        },
      });

      await model2.invoke([
        { role: 'system', content: 'You are a helpful assistant' },
        { role: 'user', content: 'What is the capital of France?' },
      ]);

      // Test 3: Error handling
      const errorModel = new ChatAnthropic({
        model: 'error-model',
        apiKey: 'mock-api-key',
        clientOptions: {
          baseURL: baseUrl,
        },
      });

      try {
        await errorModel.invoke('This will fail');
      } catch {
        // Expected error
      }
    });

    await Sentry.flush(2000);

    server.close();
  }
  await run();
}

async function run_tools() {
  function startMockAnthropicServer() {
    const app = express();
    app.use(express.json());

    app.post('/v1/messages', (req, res) => {
      const model = req.body.model;

      // Simulate tool call response
      res.json(
        anthropicMessage(model, {
          id: 'msg_tool_test_123',
          content: [
            { type: 'text', text: 'Let me check the weather for you.' },
            {
              type: 'tool_use',
              id: 'toolu_01A09q90qw90lq917835lq9',
              name: 'get_weather',
              input: { location: 'San Francisco, CA' },
            },
            { type: 'text', text: 'The weather looks great!' },
          ],
          usage: { input_tokens: 20, output_tokens: 30 },
        }),
      );
    });

    return startMockServer(app);
  }

  async function run() {
    const server = await startMockAnthropicServer();
    const baseUrl = server.url;

    await Sentry.startSpan({ op: 'function', name: 'tools' }, async () => {
      const model = new ChatAnthropic({
        model: 'claude-3-5-sonnet-20241022',
        temperature: 0.7,
        maxTokens: 150,
        apiKey: 'mock-api-key',
        clientOptions: {
          baseURL: baseUrl,
        },
      });

      await model.invoke('What is the weather in San Francisco?', {
        tools: [
          {
            name: 'get_weather',
            description: 'Get the current weather in a given location',
            input_schema: {
              type: 'object',
              properties: {
                location: {
                  type: 'string',
                  description: 'The city and state, e.g. San Francisco, CA',
                },
              },
              required: ['location'],
            },
          },
        ],
      });
    });

    await Sentry.flush(2000);

    server.close();
  }
  await run();
}

async function run_conversation() {
  function startMockAnthropicServer() {
    const app = express();
    app.use(express.json());

    app.post('/v1/messages', (req, res) => {
      res.json(
        anthropicMessage(req.body.model, {
          id: 'msg_conversation_test',
          content: 'The weather is sunny.',
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      );
    });

    return startMockServer(app);
  }

  async function run() {
    const server = await startMockAnthropicServer();
    const baseUrl = server.url;

    await Sentry.startSpan({ op: 'function', name: 'conversation' }, async () => {
      const model = new ChatAnthropic({
        model: 'claude-3-5-sonnet-20241022',
        temperature: 0,
        maxTokens: 50,
        apiKey: 'mock-api-key',
        clientOptions: { baseURL: baseUrl },
      });

      const formatStep = RunnableLambda.from(input => `Tell me about: ${input.topic}`);
      const chain = RunnableSequence.from([formatStep, model]);

      // `@langchain/core` >= 1.1.40 no longer copies `configurable` into run metadata for our handler,
      // so the integration copies the conversation id keys itself.
      await chain.invoke({ topic: 'weather' }, { configurable: { thread_id: 'thread_from_config' } });
      await chain.invoke({ topic: 'weather' }, { configurable: { sessionId: 'session_from_config' } });

      Sentry.setConversationId('conversation_from_scope');
      await chain.invoke({ topic: 'weather' }, { configurable: { thread_id: 'thread_ignored' } });
      Sentry.setConversationId(null);

      await chain.invoke({ topic: 'weather' });
    });

    await Sentry.flush(2000);
    server.close();
  }
  await run();
}

async function runScenarios() {
  const scenarios = { chat: run_chat, tools: run_tools, conversation: run_conversation };
  for (const name of process.env.LANGCHAIN_SCENARIOS.split(',')) {
    await Sentry.startNewTrace(() => scenarios[name]());
  }
}
runScenarios();
