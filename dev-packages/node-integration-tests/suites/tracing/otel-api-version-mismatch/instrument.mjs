import * as Sentry from '@sentry/node';
import { loggingTransport } from '@sentry-internal/node-integration-tests';

// Another copy of `@opentelemetry/api` with a different version created the global registry first.
globalThis[Symbol.for('opentelemetry.js.api.1')] = { version: '1.0.0' };

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  tracesSampleRate: 1.0,
  transport: loggingTransport,
  enableOpenTelemetrySetup: true,
});
