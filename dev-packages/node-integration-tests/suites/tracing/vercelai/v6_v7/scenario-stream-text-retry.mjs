import * as Sentry from '@sentry/node';
import { APICallError, streamText } from 'ai';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';

const overloaded = () =>
  new APICallError({
    message: 'Overloaded',
    url: 'https://api.example.com/v1/chat',
    requestBodyValues: {},
    statusCode: 529,
    responseHeaders: { 'retry-after-ms': '0' },
    isRetryable: true,
  });

const success = [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '0' },
  { type: 'text-delta', id: '0', delta: 'Retried response!' },
  { type: 'text-end', id: '0' },
  {
    type: 'finish',
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: {
      inputTokens: { total: 10, noCache: 10, cached: 0 },
      outputTokens: { total: 20, noCache: 20, cached: 0 },
      totalTokens: { total: 30, noCache: 30, cached: 0 },
    },
  },
];

async function run() {
  let attempt = 0;

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const result = streamText({
      experimental_telemetry: { isEnabled: true, recordInputs: true, recordOutputs: true },
      model: new MockLanguageModelV3({
        // The first attempt fails in-stream before any output, which `ai` >= 7.1.5 retries.
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks:
              attempt++ === 0
                ? [
                    { type: 'stream-start', warnings: [] },
                    { type: 'error', error: overloaded() },
                  ]
                : success,
          }),
        }),
      }),
      prompt: 'Stream me a response',
    });

    for await (const _part of result.fullStream) {
      void _part;
    }
  });
}

run();
