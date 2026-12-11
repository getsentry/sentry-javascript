import * as Sentry from '@sentry/browser';

window.Sentry = Sentry;

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
});

window.onErrorCalls = 0;
window.onerror = () => {
  window.onErrorCalls++;
};
