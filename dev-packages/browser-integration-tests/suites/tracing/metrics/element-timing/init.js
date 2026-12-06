import * as Sentry from '@sentry/browser';

window.Sentry = Sentry;

Sentry.init({
  debug: true,
  // These tests check metric contents rather than the default batching interval.
  _flushInterval: 100,
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  integrations: [Sentry.browserTracingIntegration(), Sentry.elementTimingIntegration()],
  tracesSampleRate: 1,
});
