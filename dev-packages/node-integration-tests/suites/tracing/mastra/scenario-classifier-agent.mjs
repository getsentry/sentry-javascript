import express from 'express';
import * as Sentry from '@sentry/node';
import { z } from 'zod';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { Observability } from '@mastra/observability';
import { SentryMastraExporter } from '@sentry/node';
import { Classifier } from '@mastra/core/classifier';

function startMockProvider(responses) {
  const app = express();
  app.use(express.json());

  let call = 0;
  app.post('/v1/chat/completions', (req, res) => {
    const response = responses[Math.min(call, responses.length - 1)];
    call++;
    res.json({
      id: response.id,
      object: 'chat.completion',
      created: 1,
      model: req.body.model,
      choices: [
        {
          index: 0,
          finish_reason: response.toolCalls ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: response.content ?? null,
            ...(response.toolCalls ? { tool_calls: response.toolCalls } : {}),
          },
        },
      ],
      usage: response.usage,
    });
  });

  const server = app.listen(0);
  return {
    url: `http://localhost:${server.address().port}/v1`,
    close: () => server.close(),
  };
}

const provider = startMockProvider([
  {
    id: 'chatcmpl-tool',
    toolCalls: [
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Berlin"}' },
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
  },
  {
    id: 'chatcmpl-final',
    content: 'It is 22C in Berlin.',
    usage: { prompt_tokens: 30, completion_tokens: 8, total_tokens: 38 },
  },
]);

const evaluationModel = {
  specificationVersion: 'v4',
  provider: 'typesafe-ai.evaluation',
  modelId: 'jev-latest',
  supportedQuestionTypes: ['boolean'],
  async doEvaluate() {
    return {
      answers: { yes: { type: 'boolean', probability: 0.1 } },
      usage: { inputTokens: 3, outputTokens: 1 },
      warnings: [],
    };
  },
};

function classifier(id) {
  return new Classifier({ id, model: evaluationModel, questions: { yes: { type: 'boolean', instructions: 'Yes?' } } });
}

// One classifier runs in the `requireToolApproval` callback, directly under the agent, and one inside the tool.
async function run() {
  const inTool = classifier('in-tool');
  const inApproval = classifier('in-approval');
  const agent = new Agent({
    id: 'weather_agent',
    name: 'weather_agent',
    instructions: 'Use the weather tool.',
    model: { id: 'openai/gpt-4o-mini', url: provider.url, apiKey: 'test' },
    tools: {
      get_weather: createTool({
        id: 'get_weather',
        description: 'Get weather for a city',
        inputSchema: z.object({ city: z.string() }),
        execute: async ({ city }) => {
          await inTool.evaluate({ state: city });
          return { temperature: 22, city };
        },
      }),
    },
  });

  const mastra = new Mastra({
    agents: { weather_agent: agent },
    classifiers: { inTool, inApproval },
    logger: false,
    observability: new Observability({
      configs: { default: { serviceName: 'mastra-test', exporters: [new SentryMastraExporter()] } },
    }),
  });

  try {
    await Sentry.startSpan({ op: 'function', name: 'mastra-test' }, async () => {
      await mastra.getAgent('weather_agent').generate('Weather in Berlin?', {
        maxSteps: 3,
        requireToolApproval: async ({ toolName }) => {
          const result = await inApproval.evaluate({ state: toolName });
          return result.answers.yes.probability >= 0.7;
        },
      });
    });

    await mastra.observability.shutdown();
  } finally {
    provider.close();
  }
}

run();
