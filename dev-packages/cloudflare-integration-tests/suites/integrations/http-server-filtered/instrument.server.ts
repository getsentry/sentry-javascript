import { defineCloudflareOptions } from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
}

export default defineCloudflareOptions((env: Env) => ({
  dsn: env.SENTRY_DSN,
  integrations: integrations => integrations.filter(i => i.name !== 'HttpServer'),
}));
