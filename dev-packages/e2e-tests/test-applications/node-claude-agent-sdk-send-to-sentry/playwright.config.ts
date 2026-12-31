import { getPlaywrightConfig } from '@sentry-internal/test-utils';

const config = getPlaywrightConfig(undefined, {
  // The tests read what arrived in Sentry through the sentry CLI, so there is no event proxy to start.
  webServer: [{ command: 'pnpm start', port: 3030 }],
  // Each test drives a real Claude Code run and then waits up to ~3min until its spans are queryable.
  timeout: 300_000,
  fullyParallel: true,
  workers: '100%',
});

export default config;
