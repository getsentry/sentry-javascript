import { defineCloudflareOptions } from '@sentry/nextjs/cloudflare';

export default defineCloudflareOptions((env: { E2E_TEST_DSN: string }) => ({
  dsn: env.E2E_TEST_DSN,
  environment: 'qa',
  tunnel: 'http://localhost:3031/',
  tracesSampleRate: 1.0,
}));
