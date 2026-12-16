import * as Sentry from '@sentry/nextjs';
import { eventLoopBlockIntegration } from '@sentry/node-native';

Sentry.init({
  environment: 'qa', // dynamic sampling bias to keep transactions
  dsn: process.env.NEXT_PUBLIC_E2E_TEST_DSN,
  tunnel: `http://localhost:3031/`, // proxy server
  tracesSampleRate: 1.0,
  dataCollection: { userInfo: true },
  integrations: [eventLoopBlockIntegration()],
  // debug: true,
});
