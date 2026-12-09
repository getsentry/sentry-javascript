import * as Sentry from '@sentry/node';

// Flue 3 has no telemetry API. `piDurableIntegration` traces its agents, so `Sentry.init()` is the
// whole setup.
Sentry.init({
  environment: 'qa',
  dsn: process.env.E2E_TEST_DSN,
  tunnel: 'http://localhost:3031/', // proxy server
  tracesSampleRate: 1.0,
});
