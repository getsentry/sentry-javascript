import { getPlaywrightConfig, getRuntime } from '@sentry-internal/test-utils';

const startCommands = {
  node: 'pnpm start',
  bun: 'pnpm start:bun',
  deno: 'pnpm start:deno',
  cloudflare: 'pnpm start:cloudflare',
};

const config = getPlaywrightConfig({
  startCommand: process.env.NEST_ADAPTER === 'node' ? 'pnpm start:platform-node' : startCommands[getRuntime()],
});

export default config;
