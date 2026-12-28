import * as Sentry from '@sentry/nextjs';

Sentry.init({
  dsn: 'https://public@example.com/1',
  integrations: [Sentry.browserTracingIntegration()],
  tracesSampleRate: 1,
});
