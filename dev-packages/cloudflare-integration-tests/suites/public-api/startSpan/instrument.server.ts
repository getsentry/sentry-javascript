import { defineCloudflareOptions } from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
}

export default defineCloudflareOptions((env: Env) => ({
  dsn: env.SENTRY_DSN,
  tracesSampleRate: 1.0,
  release: '1.0.0',
}));
