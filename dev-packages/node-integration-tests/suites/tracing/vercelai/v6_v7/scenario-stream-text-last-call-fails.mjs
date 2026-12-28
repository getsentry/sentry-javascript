import * as Sentry from '@sentry/node';
import { stepCountIs, streamText, tool } from 'ai';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { z } from 'zod';

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    let callCount = 0;

    const result = streamText({
      experimental_telemetry: { isEnabled: true, recordInputs: true, recordOutputs: true },
      model: new MockLanguageModelV3({
        doStream: async () => {
          if (callCount++ === 0) {
            return {
              stream: simulateReadableStream({
                chunks: [
                  { type: 'stream-start', warnings: [] },
                  {
                    type: 'tool-call',
                    toolCallId: 'call-1',
                    toolName: 'getWeather',
                    input: JSON.stringify({ location: 'San Francisco' }),
                  },
                  {
                    type: 'finish',
                    finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                    usage: {
                      inputTokens: { total: 10, noCache: 10, cached: 0 },
                      outputTokens: { total: 20, noCache: 20, cached: 0 },
                      totalTokens: { total: 30, noCache: 30, cached: 0 },
                    },
                  },
                ],
              }),
            };
          }
          // The provider fails after streaming output, so `ai` does not retry and the run fails in-stream.
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: '0' },
                { type: 'text-delta', id: '0', delta: 'Sunny, ' },
                { type: 'error', error: new Error('Provider stream failed') },
              ],
            }),
          };
        },
      }),
      tools: {
        getWeather: tool({
          description: 'Get the current weather for a location',
          inputSchema: z.object({ location: z.string() }),
          execute: async ({ location }) => `Weather in ${location}: Sunny, 72°F`,
        }),
      },
      stopWhen: stepCountIs(5),
      prompt: 'What is the weather in San Francisco?',
      onError: () => {},
    });

    for await (const _part of result.fullStream) {
      void _part;
    }

    // The provider reports the failure as the finish reason instead of an error chunk.
    const finishedWithError = streamText({
      experimental_telemetry: { isEnabled: true },
      model: new MockLanguageModelV3({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              {
                type: 'finish',
                finishReason: { unified: 'error', raw: 'error' },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cached: 0 },
                  outputTokens: { total: 0, noCache: 0, cached: 0 },
                  totalTokens: { total: 10, noCache: 10, cached: 0 },
                },
              },
            ],
          }),
        }),
      }),
      prompt: 'Stream me a response',
    });

    for await (const _part of finishedWithError.fullStream) {
      void _part;
    }

    // The second step's model call rejects before it streams anything.
    let rejectedCallCount = 0;
    const rejectedStep = streamText({
      experimental_telemetry: { isEnabled: true },
      maxRetries: 0,
      model: new MockLanguageModelV3({
        doStream: async () => {
          if (rejectedCallCount++ === 0) {
            return {
              stream: simulateReadableStream({
                chunks: [
                  { type: 'stream-start', warnings: [] },
                  {
                    type: 'tool-call',
                    toolCallId: 'call-2',
                    toolName: 'getWeather',
                    input: JSON.stringify({ location: 'Berlin' }),
                  },
                  {
                    type: 'finish',
                    finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                    usage: {
                      inputTokens: { total: 10, noCache: 10, cached: 0 },
                      outputTokens: { total: 20, noCache: 20, cached: 0 },
                      totalTokens: { total: 30, noCache: 30, cached: 0 },
                    },
                  },
                ],
              }),
            };
          }
          throw new Error('Provider request failed');
        },
      }),
      tools: {
        getWeather: tool({
          description: 'Get the current weather for a location',
          inputSchema: z.object({ location: z.string() }),
          execute: async ({ location }) => `Weather in ${location}: Cloudy, 12°C`,
        }),
      },
      stopWhen: stepCountIs(5),
      prompt: 'What is the weather in Berlin?',
      onError: () => {},
    });

    for await (const _part of rejectedStep.fullStream) {
      void _part;
    }
  });
}

run();
