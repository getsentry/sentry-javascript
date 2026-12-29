import * as Sentry from '@sentry/node';
import { streamText } from 'ai';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';

let attempt = 0;

async function run() {
  const result = streamText({
    model: new MockLanguageModelV3({
      // The first attempt fails after some output, which `ai` retries when `streamRetries` is set.
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: '0' },
            { type: 'text-delta', id: '0', delta: 'Hello' },
            ...(attempt++ === 0
              ? [{ type: 'error', error: new Error('Connection lost') }]
              : [
                  { type: 'text-end', id: '0' },
                  {
                    type: 'finish',
                    finishReason: { unified: 'stop', raw: 'stop' },
                    usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
                  },
                ]),
          ],
        }),
      }),
    }),
    prompt: 'Hello',
    streamRetries: 1,
  });
  await result.consumeStream();

  // So that a captured error arrives before the message.
  await Sentry.flush();
  Sentry.captureMessage(`${attempt} attempts, finish reason ${await result.finishReason}`);
}

run();
