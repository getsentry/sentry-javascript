import { experimentalReportSdkConfigIntegration } from '@sentry/core';
import * as Sentry from '@sentry/node';
import { loggingTransport } from '@sentry-internal/node-integration-tests';

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  transport: loggingTransport,
  integrations: [
    experimentalReportSdkConfigIntegration(),
    Sentry.captureConsoleIntegration({ levels: ['error'] }),
    Sentry.rewriteFramesIntegration({ root: '/srv/app', prefix: 'app:///' }),
    Sentry.zodErrorsIntegration(),
  ],
});

// eslint-disable-next-line @typescript-eslint/no-floating-promises
Sentry.flush();
