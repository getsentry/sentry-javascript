import * as Sentry from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
}

export default Sentry.defineCloudflareOptions((env: Env) => ({
  dsn: env.SENTRY_DSN,
  tracesSampleRate: 1.0,
  // Deliberately left unset, the global tracer provider stays OTel's noop, so the spans below
  // must not reach Sentry.
}));
