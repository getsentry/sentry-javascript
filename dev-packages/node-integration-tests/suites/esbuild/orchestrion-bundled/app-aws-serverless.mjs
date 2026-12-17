import * as Sentry from '@sentry/aws-serverless';
import DataLoader from 'dataloader';

Sentry.init({ tracesSampleRate: 0 });

void new DataLoader(async keys => keys).load(1).then(() => {
  const bundler = JSON.stringify([...(globalThis.__SENTRY_ORCHESTRION__?.bundler ?? [])]);
  // eslint-disable-next-line no-console
  console.log(`DEP_LOADED bundler=${bundler}`);
});
