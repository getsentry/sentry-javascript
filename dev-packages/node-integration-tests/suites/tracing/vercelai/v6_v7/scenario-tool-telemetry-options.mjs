import * as Sentry from '@sentry/node';
import { generateText, tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';

function callTool(toolName, experimental_telemetry) {
  return generateText({
    experimental_telemetry,
    tools: {
      [toolName]: tool({
        inputSchema: z.object({ location: z.string() }),
        execute: async ({ location }) => `Sunny in ${location}`,
      }),
    },
    prompt: 'What is the weather in San Francisco?',
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cached: 0 },
          outputTokens: { total: 20, noCache: 20, cached: 0 },
        },
        content: [
          {
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName,
            input: JSON.stringify({ location: 'San Francisco' }),
          },
        ],
        warnings: [],
      }),
    }),
  });
}

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    await callTool('withoutInputs', { isEnabled: true, recordInputs: false });
    await callTool('withoutOutputs', { recordOutputs: false });
    await callTool('disabled', { isEnabled: false });
  });
}

run();
