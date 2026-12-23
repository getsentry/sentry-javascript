import * as Sentry from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
  ALLOWED_DSNS: string;
}

export default Sentry.defineCloudflareOptions((env: Env) => ({
  dsn: env.SENTRY_DSN,
  integrations: [Sentry.serveTunnelIntegration({ allowedDsns: env.ALLOWED_DSNS.split(',') })],
}));
