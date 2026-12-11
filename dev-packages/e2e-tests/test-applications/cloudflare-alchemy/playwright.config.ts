import { getPlaywrightConfig } from '@sentry-internal/test-utils';

export default getPlaywrightConfig(
  {
    startCommand: 'pnpm dev',
    port: 8787,
  },
  {
    workers: '100%',
    retries: 0,
  },
);
