import * as Sentry from '@sentry/node';

Sentry.init();

// eslint-disable-next-line @typescript-eslint/no-floating-promises
(async () => {
  Sentry.captureException(new Error('gets the rate limit'));
  await Sentry.flush();
  Sentry.captureException(new Error('dropped by the rate limit'));
})();
