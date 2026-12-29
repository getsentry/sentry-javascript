import * as Sentry from '@sentry/node';

// No `loggingTransport`: it writes to stdout, which the stdio server uses for MCP messages.
Sentry.init({
  release: '1.0',
  tracesSampleRate: 1.0,
});
