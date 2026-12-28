import { ChatAnthropic } from '@langchain/anthropic';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { RunnableLambda } from '@langchain/core/runnables';
// Sets up the AsyncLocalStorage that passes a parent run's config to its children.
import '@langchain/langgraph';
import * as Sentry from '@sentry/node';
import express from 'express';
import { anthropicMessage, startMockServer } from '@sentry-internal/node-integration-tests';

function startMockAnthropicServer() {
  const app = express();
  app.use(express.json());

  app.post('/v1/messages', (req, res) => {
    res.json(
      anthropicMessage(req.body.model, {
        id: 'msg_shared_options_test',
        content: 'The weather is sunny.',
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    );
  });

  return startMockServer(app);
}

// Stands in for a tracer such as LangSmith, which each request passes to its own parent run.
class RecordingHandler extends BaseCallbackHandler {
  name = 'RecordingHandler';
  chatModelRuns = 0;

  handleChatModelStart() {
    this.chatModelRuns++;
  }
}

async function run() {
  const server = await startMockAnthropicServer();
  const baseUrl = server.url;

  await Sentry.startSpan({ op: 'function', name: 'main' }, async span => {
    const model = new ChatAnthropic({
      model: 'claude-3-5-sonnet-20241022',
      apiKey: 'mock-api-key',
      clientOptions: { baseURL: baseUrl },
    });

    const sharedOptions = { configurable: { thread_id: 'shared_thread' } };
    const handleRequest = RunnableLambda.from(input => model.invoke(input, sharedOptions));

    const tracerA = new RecordingHandler();
    const tracerB = new RecordingHandler();
    // Outside a parent run first, then under two different ones.
    await model.invoke('What is the weather in Rome?', sharedOptions);
    await handleRequest.invoke('What is the weather in Paris?', { callbacks: [tracerA] });
    await handleRequest.invoke('What is the weather in Berlin?', { callbacks: [tracerB] });
    // A spread of the shared object must not carry over the first call's conversation id.
    await model.invoke('What is the weather in Oslo?', {
      ...sharedOptions,
      configurable: { thread_id: 'other_thread' },
    });

    span.setAttributes({
      'test.tracer_a_runs': tracerA.chatModelRuns,
      'test.tracer_b_runs': tracerB.chatModelRuns,
    });
  });
  server.close();
}

run();
