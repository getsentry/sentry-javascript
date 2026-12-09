import * as Sentry from '@sentry/nextjs';

// Tracing is on and nothing sends logs, so the setup hint for coding agents is about logs.
Sentry.init({
  dsn: process.env.E2E_TEST_DSN,
  tracesSampleRate: 1,
});
