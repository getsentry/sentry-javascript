import * as Sentry from '@sentry/node';
import { loggingTransport } from '@sentry-internal/node-integration-tests';

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  release: '1.0',
  transport: loggingTransport,
});

function captureError(message: string): void {
  Sentry.captureException(new Error(message, { cause: new Error('shared cause') }));
}

// One call site for all captures, so that only the messages of the outer errors differ.
for (const message of ['first error', 'second error', 'second error']) {
  captureError(message);
}

// Some causes have no stack frames, for example the errors of `fs.readFile`.
const causeWithoutFrames = new Error('cause without frames');
causeWithoutFrames.stack = undefined;

Sentry.captureException(new Error('same message', { cause: causeWithoutFrames }));
Sentry.captureException(new Error('same message', { cause: causeWithoutFrames }));
