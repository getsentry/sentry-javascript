import { defineCloudflareOptions } from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
  SERVER_URL: string;
}

export default defineCloudflareOptions((env: Env) => ({
  dsn: env.SENTRY_DSN,
  tracesSampleRate: 0,
  ignoreSpans: ['ignored-child'],
  tracePropagationTargets: [env.SERVER_URL],
}));
