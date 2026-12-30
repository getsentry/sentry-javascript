import * as Sentry from '@sentry/browser';

window.Sentry = Sentry;

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  integrations: [
    Sentry.voidRouterBrowserTracingIntegration({
      beforeStartSpan: options =>
        options.op === 'navigation'
          ? { ...options, name: 'custom' }
          : { ...options, attributes: { ...options.attributes, 'url.full': 'filtered' } },
    }),
  ],
  tracesSampleRate: 1,
});
