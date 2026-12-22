import { defineCloudflareOptions } from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN: string;
}

export default defineCloudflareOptions((env: Env) => ({
  dsn: env.SENTRY_DSN,
  tracesSampleRate: 1.0,
  // Responses only. Asserting that prompts are *absent* is what makes this suite fail if the
  // binding is ever wrapped before the SDK is initialized again, since the fallback collects both.
  dataCollection: { genAI: { inputs: false } },
}));
