import * as Sentry from '@sentry/node';
import Dataloader from 'dataloader';

async function run() {
  // The Node transport does this for every envelope it sends.
  Sentry.suppressTracing(() => {});

  await Sentry.startSpan({ name: 'parent' }, async () => {
    await Promise.resolve();
    await new Dataloader(async keys => keys).load('user-1');
  });
}

run();
