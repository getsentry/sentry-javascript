import * as Sentry from '@sentry/node';
import { experimental_decide, generateText, stepCountIs, tool } from 'ai';
import { Experimental_DecisionMockModelV4, MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';

const usage = {
  inputTokens: { total: 10, noCache: 10, cached: 0 },
  outputTokens: { total: 20, noCache: 20, cached: 0 },
  totalTokens: { total: 30, noCache: 30, cached: 0 },
};

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    let callCount = 0;

    await generateText({
      telemetry: { functionId: 'support' },
      model: new MockLanguageModelV3({
        doGenerate: async () =>
          callCount++ === 0
            ? {
                finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                usage,
                content: [
                  {
                    type: 'tool-call',
                    toolCallId: 'call-1',
                    toolName: 'triageTicket',
                    input: JSON.stringify({ ticket: 'I was charged twice' }),
                  },
                ],
                warnings: [],
              }
            : {
                finishReason: { unified: 'stop', raw: 'stop' },
                usage,
                content: [{ type: 'text', text: 'Routed to billing.' }],
                warnings: [],
              },
      }),
      tools: {
        triageTicket: tool({
          description: 'Route a support ticket',
          inputSchema: z.object({ ticket: z.string() }),
          execute: async ({ ticket }) => {
            const { answers } = await experimental_decide({
              model: new Experimental_DecisionMockModelV4({
                provider: 'gateway',
                modelId: 'typesafe-ai/jev',
                doDecide: async () => ({
                  answers: { isBilling: { type: 'boolean', probability: 0.97 } },
                  usage: { inputTokens: 40, outputTokens: 2 },
                  warnings: [],
                }),
              }),
              state: ticket,
              questions: { isBilling: { type: 'boolean', instructions: 'Is this a billing problem?' } },
            });
            return answers.isBilling.probability > 0.5 ? 'billing' : 'technical';
          },
        }),
      },
      stopWhen: stepCountIs(3),
      prompt: 'I was charged twice',
    });
  });
}

run();
