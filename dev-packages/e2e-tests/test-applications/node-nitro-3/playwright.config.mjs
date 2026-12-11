import { getPlaywrightConfig } from '@sentry-internal/test-utils';

const testEnv = process.env.TEST_ENV || 'production';

const getStartCommand = () => {
  switch (testEnv) {
    case 'development':
      // Without it, the Nitro CLI picks the Vite builder because `vite.config.ts` registers Nitro's plugin.
      return 'PORT=3030 NITRO_BUILDER=rolldown pnpm exec nitro dev --port 3030';
    case 'vite-development':
      return 'PORT=3030 E2E_SENTRY_SETUP=vite pnpm exec vite dev --port 3030';
    case 'production':
      return 'pnpm start';
    default:
      throw new Error(`Unknown test env: ${testEnv}`);
  }
};

export default getPlaywrightConfig({
  startCommand: getStartCommand(),
});
