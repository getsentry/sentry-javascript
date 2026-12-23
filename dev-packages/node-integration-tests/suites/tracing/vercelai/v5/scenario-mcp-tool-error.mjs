import * as Sentry from '@sentry/node';
import { generateText, tool } from 'ai';
import { MockLanguageModelV2 } from 'ai/test';
import { z } from 'zod';

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    await generateText({
      model: new MockLanguageModelV2({
        doGenerate: async () => ({
          finishReason: 'tool-calls',
          usage: { inputTokens: 15, outputTokens: 25, totalTokens: 40 },
          content: [
            { type: 'tool-call', toolCallId: 'call-1', toolName: 'failingTool', input: '{}' },
            { type: 'tool-call', toolCallId: 'call-2', toolName: 'succeedingTool', input: '{}' },
          ],
        }),
      }),
      tools: {
        // `@ai-sdk/mcp` tools resolve with the MCP server's `CallToolResult`, also when the tool failed.
        failingTool: tool({
          inputSchema: z.object({}),
          execute: async () => ({ content: [{ type: 'text', text: 'Upstream returned 502' }], isError: true }),
        }),
        succeedingTool: tool({
          inputSchema: z.object({}),
          execute: async () => ({ content: [{ type: 'text', text: 'Sunny' }], isError: false }),
        }),
      },
      prompt: 'Call both tools',
    });
  });
}

run();
