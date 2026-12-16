import * as Sentry from '@sentry/nextjs';
import { CLIENT_DSN } from './sentry.config.shared';

Sentry.init({
  dsn: CLIENT_DSN,
  environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || 'server-trace-link',
  tracesSampleRate: 1.0,
  // v11 replaced `sendDefaultPii` with `dataCollection`
  dataCollection: { userInfo: false },
  debug: false,
});

// Exposes root spans and `browser.request` spans so the test driver can read trace ids and links.
const debugWindow = window as unknown as { __sentryDebug: { roots: unknown[]; requests: unknown[] } };
debugWindow.__sentryDebug = { roots: [], requests: [] };
Sentry.getClient()?.on('spanStart', span => {
  if (Sentry.getRootSpan(span) === span) {
    const { attributes, trace_id, span_id, parent_span_id } = Sentry.spanToJSON(span);
    debugWindow.__sentryDebug.roots.push({
      op: attributes['sentry.op'],
      trace_id,
      span_id,
      parent_span_id,
      sampled: span.spanContext().traceFlags,
    });
  }
});
Sentry.getClient()?.on('spanEnd', span => {
  const json = Sentry.spanToJSON(span);
  if (json.attributes['sentry.op'] === 'browser.request') {
    debugWindow.__sentryDebug.requests.push({
      trace_id: json.trace_id,
      span_id: json.span_id,
      server_trace: json.attributes['sentry.server_trace'],
      links: json.links,
    });
  }
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
