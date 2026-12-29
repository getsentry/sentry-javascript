import * as Sentry from '@sentry/node';
import { streamText } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';

const failingModel = message =>
  new MockLanguageModelV3({
    doStream: async () => {
      throw new Error(message);
    },
  });

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const failed = streamText({ model: failingModel('Provider is down'), prompt: 'Hello', maxRetries: 0 });
    // Rejects with a `NoOutputGeneratedError`, which must not become a second event.
    await failed.text.then(undefined, error => Sentry.captureException(error));
    // So that this error arrives before the next one.
    await Sentry.flush();

    const reported = streamText({ model: failingModel('Reported by the app'), prompt: 'Hello', maxRetries: 0 });
    for await (const part of reported.fullStream) {
      if (part.type === 'error') {
        Sentry.captureException(part.error, { tags: { reportedBy: 'app' } });
      }
    }

    await streamText({
      model: failingModel('Handled by the app'),
      prompt: 'Hello',
      maxRetries: 0,
      onError: () => {},
    }).consumeStream();

    await streamText({
      experimental_telemetry: { isEnabled: false },
      model: failingModel('Telemetry is off'),
      prompt: 'Hello',
      maxRetries: 0,
    }).consumeStream();

    const controller = new AbortController();
    await streamText({
      model: new MockLanguageModelV3({
        doStream: async () => {
          controller.abort('Client disconnected');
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
  });
}

run();
