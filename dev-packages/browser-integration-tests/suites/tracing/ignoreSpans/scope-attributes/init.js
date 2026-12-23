import * as Sentry from '@sentry/browser';

window.Sentry = Sentry;

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  ignoreSpans: [{ attributes: { document_hid_once: true } }, { attributes: { render_duration: 150 } }],
  tracesSampleRate: 1,
  debug: true,
});
