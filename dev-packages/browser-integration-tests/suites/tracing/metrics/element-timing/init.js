import * as Sentry from '@sentry/browser';

window.Sentry = Sentry;

Sentry.init({
  debug: true,
  // We assert on metric contents, not when they are sent, so a shorter flush interval avoids unnecessary waiting.
  _flushInterval: 100,
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  integrations: [Sentry.browserTracingIntegration(), Sentry.elementTimingIntegration()],
  tracesSampleRate: 1,
});
