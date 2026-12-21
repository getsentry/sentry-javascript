import * as Sentry from '@sentry/elysia';

Sentry.init({
  dsn: process.env.E2E_TEST_DSN,
  tunnel: 'http://localhost:3031/',
  tracesSampleRate: 1,
});
