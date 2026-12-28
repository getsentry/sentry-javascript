import * as Sentry from '@sentry/node';
import { loggingTransport } from '@sentry-internal/node-integration-tests';

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  release: '1.0',
  tracesSampleRate: 1.0,
  transport: loggingTransport,
  integrations: [
    Sentry.nativeNodeFetchIntegration({
      responseHook: (span, { request }) => {
        Sentry.getCurrentScope().setTag('hook_path', request.path);
        const activeSpan = Sentry.getActiveSpan();
        span.setAttribute('hook.caller', Sentry.getIsolationScope().getScopeData().tags.caller);
        span.setAttribute('hook.active_span', activeSpan && Sentry.spanToJSON(activeSpan).span_id);
      },
    }),
  ],
});
