import * as Sentry from '@sentry/nextjs';
import { SERVER_DSN } from './sentry.config.shared';

Sentry.init({
  dsn: SERVER_DSN,
  environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || 'server-trace-link',
  tracesSampleRate: 1.0,
  // v11 replaced `sendDefaultPii` with `dataCollection`
  dataCollection: { userInfo: false },
  debug: false,
});
