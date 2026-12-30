import { bunHttpServerIntegration, fetchIntegration } from '@sentry/bun';
import * as Sentry from '@sentry/nuxt';

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  tracesSampleRate: 1.0, //  Capture 100% of the transactions
  enableLogs: true,
  tunnel: 'http://localhost:3031/', // proxy server
  // Several tests trigger the same server error one after another, which Dedupe would drop.
  integrations: integrations => [
    ...integrations.filter(integration => integration.name !== 'Dedupe'),
    Sentry.nitroScheduledTasksIntegration(),
    // Bun emits neither the `node:http` diagnostics channel nor the undici channels the Node SDK listens to, so these
    // replace its incoming request and outgoing `fetch` instrumentation.
    bunHttpServerIntegration(),
    fetchIntegration(),
  ],
});
