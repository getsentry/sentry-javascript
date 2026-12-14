import { getPlaywrightConfig } from '@sentry-internal/test-utils';

const config = getPlaywrightConfig({
  startCommand: 'pnpm start',
  port: 4173,
});

export default {
  ...config,
  workers: process.env.CI ? 8 : config.workers,
};
