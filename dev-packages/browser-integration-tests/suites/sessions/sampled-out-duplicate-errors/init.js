import * as Sentry from '@sentry/browser';

window.Sentry = Sentry;
window.beforeSendCalls = 0;

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  release: '0.1',
  sampleRate: 0.5,
  beforeSend(event) {
    window.beforeSendCalls++;
    return event;
  },
});
