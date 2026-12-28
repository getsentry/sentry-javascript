import { getPlaywrightConfig, getRuntime } from '@sentry-internal/test-utils';

const testEnv = process.env.TEST_ENV || 'production';

const productionStartCommands = {
  node: 'pnpm start',
  bun: 'pnpm start:bun',
  deno: 'pnpm start:deno',
};

const getStartCommand = () => {
  switch (testEnv) {
    case 'development':
      // Without it, the Nitro CLI picks the Vite builder because `vite.config.ts` registers Nitro's plugin.
      return 'PORT=3030 NITRO_BUILDER=rolldown pnpm exec nitro dev --port 3030';
    case 'vite-development':
      return 'PORT=3030 E2E_SENTRY_SETUP=vite pnpm exec vite dev --port 3030';
    case 'production':
      return productionStartCommands[getRuntime()];
    default:
      throw new Error(`Unknown test env: ${testEnv}`);
  }
};

export default getPlaywrightConfig({
  startCommand: getStartCommand(),
});
