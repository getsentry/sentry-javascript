import { generateText, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import * as Sentry from '@sentry/nextjs';

export const dynamic = 'force-dynamic';

// Error trace handling in tool calls
async function runAITest() {
  await generateText({
    model: new MockLanguageModelV4({
      doGenerate: async () => ({
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
        usage: {
          inputTokens: { total: 15, noCache: 15, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 25, text: 25, reasoning: 0 },
        },
        content: [
          { type: 'text', text: 'Tool call completed!' },
          {
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'getWeather',
            input: JSON.stringify({ location: 'San Francisco' }),
          },
        ],
        warnings: [],
      }),
    }),
    tools: {
      getWeather: tool({
        inputSchema: z.object({ location: z.string() }),
        execute: async (): Promise<string> => {
          throw new Error('Tool call failed');
        },
      }),
    },
    prompt: 'What is the weather in San Francisco?',
  });
}

export default async function Page() {
  await Sentry.startSpan({ op: 'function', name: 'ai-error-test' }, async () => {
    return await runAITest();
  });

  return (
    <div>
      <h1>AI Test Results</h1>
    </div>
  );
}
