import * as Sentry from '@sentry/nextjs';

Sentry.init({
  environment: 'qa', // dynamic sampling bias to keep transactions
  dsn: process.env.NEXT_PUBLIC_E2E_TEST_DSN,
  tunnel: `http://localhost:3031/`, // proxy server
  tracesSampleRate: 1.0,
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;

// Lets the tests wait until the idle span of a page load or navigation ended.
Object.assign(window, { __SENTRY_ACTIVE_SPAN__: () => !!Sentry.getActiveSpan() });
