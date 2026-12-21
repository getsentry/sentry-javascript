import * as Sentry from '@sentry/node';
import { generateText, tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    await generateText({
      telemetry: process.env.NO_INPUTS ? { recordInputs: false } : undefined,
      model: new MockLanguageModelV3({
        doGenerate: async () => ({
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage: {
            inputTokens: { total: 15, noCache: 15, cached: 0 },
            outputTokens: { total: 25, noCache: 25, cached: 0 },
            totalTokens: { total: 40, noCache: 40, cached: 0 },
          },
          content: [
            { type: 'tool-call', toolCallId: 'call-1', toolName: 'failingTool', input: '{}' },
            { type: 'tool-call', toolCallId: 'call-2', toolName: 'succeedingTool', input: '{}' },
          ],
          warnings: [],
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
