import * as Sentry from '@sentry/node';

async function run() {
  // The Node transport does this for every envelope it sends.
  Sentry.suppressTracing(() => {});

  await Sentry.startSpan({ name: 'parent' }, async () => {
    await Promise.resolve();
    Sentry.startSpan({ name: 'child' }, () => {});
  });
}

run();
