import { getPlaywrightConfig } from '@sentry-internal/test-utils';

const config = getPlaywrightConfig({
  startCommand: `pnpm start`,
});

export default {
  ...config,
  workers: process.env.CI ? 8 : config.workers,
};
