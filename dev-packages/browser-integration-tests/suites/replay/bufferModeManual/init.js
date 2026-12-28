import * as Sentry from '@sentry/browser';

window.Sentry = Sentry;
window.Replay = Sentry.replayIntegration({
  flushMinDelay: 200,
  flushMaxDelay: 200,
  minReplayDuration: 0,
});

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  replaysSessionSampleRate: 0.0,
  replaysOnErrorSampleRate: 0.0,

  integrations: [window.Replay],
});

// Replay links an error only after the response arrives, so tests wait for this instead of the request.
window._sentEvents = 0;
Sentry.getClient().on('afterSendEvent', () => {
  window._sentEvents++;
});
