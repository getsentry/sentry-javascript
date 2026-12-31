import * as Sentry from '@sentry/node';

Sentry.init({
  environment: 'qa', // dynamic sampling bias to keep traces
  dsn: process.env.E2E_TEST_DSN,
  tracesSampleRate: 1,
});
