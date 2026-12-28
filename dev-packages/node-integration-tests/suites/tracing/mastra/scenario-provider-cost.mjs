import * as Sentry from '@sentry/node';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { Observability } from '@mastra/observability';
import { SentryMastraExporter } from '@sentry/node';

const usage = { inputTokens: 12, outputTokens: 7, totalTokens: 19 };
// Vercel AI Gateway reports the billed USD cost of the call as a decimal string.
const providerMetadata = { gateway: { cost: '0.00042' } };

const model = {
  specificationVersion: 'v2',
  provider: 'gateway',
  modelId: 'gpt-4o-mini',
  supportedUrls: {},
  async doGenerate() {
    return {
      content: [{ type: 'text', text: 'It is 22C in Berlin.' }],
      finishReason: 'stop',
      usage,
      providerMetadata,
      warnings: [],
    };
  },
};

async function run() {
  const agent = new Agent({
    id: 'weather_agent',
    name: 'weather_agent',
    instructions: 'You report the weather.',
    model,
  });

  const mastra = new Mastra({
    agents: { weather_agent: agent },
    logger: false,
    observability: new Observability({
      configs: {
        default: {
          serviceName: 'mastra-test',
          exporters: [new SentryMastraExporter()],
        },
      },
    }),
  });

  await Sentry.startSpan({ op: 'function', name: 'mastra-test' }, async () => {
    await mastra.getAgent('weather_agent').generate('What is the weather in Berlin?');
  });

  await mastra.observability.shutdown();
}

run();
