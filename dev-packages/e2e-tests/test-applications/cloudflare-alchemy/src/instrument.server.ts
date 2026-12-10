import { defineCloudflareOptions } from '@sentry/cloudflare';

export default defineCloudflareOptions<{ E2E_TEST_DSN: string }>(env => ({
  dsn: env.E2E_TEST_DSN,
  environment: 'qa',
  tunnel: 'http://localhost:3031/',
  tracesSampleRate: 1.0,
}));
