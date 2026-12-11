import { getPlaywrightConfig } from '@sentry-internal/test-utils';

const testEnv = process.env.TEST_ENV;
const useOrchestrion = process.env.USE_ORCHESTRION === '1';

if (!testEnv) {
  throw new Error('No test env defined');
}

let startCommand = testEnv === 'development' ? 'pnpm dev' : 'pnpm start';

if (useOrchestrion) {
  startCommand = `${startCommand}:orchestrion`;
}

const config = getPlaywrightConfig(
  { startCommand },
  // Each test drives a real OpenRouter tool-calling turn (two model calls) and
  // then waits for the streamed spans to flush, which does not fit the default
  // 30s test timeout when the provider is slow.
  { timeout: 90_000 },
);

if (testEnv === 'development') {
  const server = config.webServer.find(server => server.command === startCommand);
  // EVE opens its port before attaching its HTTP handler, so even an HTTP readiness probe can hang.
  delete server.port;
  server.wait = {
    stdout: /\[DEV\] (?:ready|server listening) at/,
    stderr: /\[DEV\] (?:ready|server listening) at/,
  };
}

export default config;
