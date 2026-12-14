import { getPlaywrightConfig } from '@sentry-internal/test-utils';

const config = getPlaywrightConfig({
  startCommand: 'pnpm preview --port 3030',
  port: 3030,
});

export default {
  ...config,
  workers: process.env.CI ? 8 : config.workers,
};
