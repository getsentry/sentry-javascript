import * as Sentry from '@sentry/node';
import { streamText } from 'ai';
import { MockLanguageModelV1 } from 'ai/test';

async function run() {
  await streamText({
    model: new MockLanguageModelV1({
      doStream: async () => {
        throw new Error('Provider is down');
      },
    }),
    prompt: 'Hello',
    maxRetries: 0,
  }).consumeStream();

  const controller = new AbortController();
  await streamText({
    model: new MockLanguageModelV1({
      doStream: async () => {
        controller.abort(new Error('Client disconnected'));
        throw controller.signal.reason;
      },
    }),
    prompt: 'Hello',
    maxRetries: 0,
    abortSignal: controller.signal,
  }).consumeStream();

  // So that every captured error arrives before the message.
  await Sentry.flush();
  Sentry.captureMessage('done');
}

run();
