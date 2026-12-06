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
  // EVE opens its TCP port before its HTTP request handler is ready.
  { startCommand, url: 'http://localhost:3030/eve/v1/health' },
  // Each test drives a real OpenRouter tool-calling turn (two model calls) and
  // then waits for the streamed spans to flush, which does not fit the default
  // 30s test timeout when the provider is slow.
  { timeout: 90_000 },
);

export default config;
