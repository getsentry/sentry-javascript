import * as Sentry from '@sentry/browser';

window.Sentry = Sentry;

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  traceLifecycle: 'static',
  integrations: [Sentry.voidRouterBrowserTracingIntegration({ instrumentPageLoad: false })],
  tracesSampleRate: 1,
});
