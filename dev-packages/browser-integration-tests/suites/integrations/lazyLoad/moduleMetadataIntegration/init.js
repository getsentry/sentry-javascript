import * as Sentry from '@sentry/browser';

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
});

window.Sentry = {
  ...Sentry,
  // Ensure this is _not_ set
  moduleMetadataIntegration: undefined,
};
