import * as Sentry from '@sentry/node';
import 'generic-pool';
import 'lru-memoizer';

Sentry.init({ tracesSampleRate: 0 });

// Left external by the build, so the runtime hook sees it.
void import('dataloader').then(() => {
  const { bundler = [], runtime = [] } = globalThis.__SENTRY_ORCHESTRION__ ?? {};
  // eslint-disable-next-line no-console
  console.log(`bundler=${JSON.stringify([...bundler])} runtime=${JSON.stringify(runtime)}`);
});
