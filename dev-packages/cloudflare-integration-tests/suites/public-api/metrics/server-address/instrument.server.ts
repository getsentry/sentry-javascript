import { defineCloudflareOptions } from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
}

export default defineCloudflareOptions((env: Env) => ({
  dsn: env.SENTRY_DSN,
  release: '1.0.0',
  environment: 'test',
  serverName: 'mi-servidor.com',
}));
