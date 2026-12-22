import { generateText, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import * as Sentry from '@sentry/nextjs';

export const dynamic = 'force-dynamic';

async function runAITest() {
  const result1 = await generateText({
    model: new MockLanguageModelV4({
      doGenerate: async () => ({
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 20, text: 20, reasoning: 0 },
        },
        content: [{ type: 'text', text: 'First span here!' }],
        warnings: [],
      }),
    }),
    prompt: 'Where is the first span?',
  });

  // Telemetry explicitly enabled
  const result2 = await generateText({
    telemetry: { isEnabled: true },
    model: new MockLanguageModelV4({
      doGenerate: async () => ({
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 20, text: 20, reasoning: 0 },
        },
        content: [{ type: 'text', text: 'Second span here!' }],
        warnings: [],
      }),
    }),
    prompt: 'Where is the second span?',
  });

  // With tool calls and tool results
  const result3 = await generateText({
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
        execute: async ({ location }) => {
          return `Weather in ${location}: Sunny, 72°F`;
        },
      }),
    },
    prompt: 'What is the weather in San Francisco?',
  });

  // Telemetry explicitly disabled, should not be captured
  const result4 = await generateText({
    telemetry: { isEnabled: false },
    model: new MockLanguageModelV4({
      doGenerate: async () => ({
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 20, text: 20, reasoning: 0 },
        },
        content: [{ type: 'text', text: 'Third span here!' }],
        warnings: [],
      }),
    }),
    prompt: 'Where is the third span?',
  });

  return {
    result1: result1.text,
    result2: result2.text,
    result3: result3.text,
    result4: result4.text,
  };
}

export default async function Page() {
  const results = await Sentry.startSpan({ op: 'function', name: 'ai-test' }, async () => {
    return await runAITest();
  });

  return (
    <div>
      <h1>AI Test Results</h1>
      <pre id="ai-results">{JSON.stringify(results, null, 2)}</pre>
    </div>
  );
}
