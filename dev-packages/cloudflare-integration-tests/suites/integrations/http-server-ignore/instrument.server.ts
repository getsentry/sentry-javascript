import * as Sentry from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
}

export default Sentry.defineCloudflareOptions((env: Env) => ({
  dsn: env.SENTRY_DSN,
  integrations: [
    Sentry.httpServerIntegration({
      ignoreRequestBody: url => url.includes('/health') || url.includes('/upload'),
    }),
  ],
}));
