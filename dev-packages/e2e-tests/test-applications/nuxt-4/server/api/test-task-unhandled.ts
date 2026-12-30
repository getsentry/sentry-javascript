import { runTask } from '#imports';
import * as Sentry from '@sentry/nuxt';
import { defineEventHandler, getQuery } from 'h3';

export default defineEventHandler(async event => {
  // The SDK sends events in parallel. With this, every event of an earlier request arrives before the events of this
  // one, so the test can tell when the SDK is done with a request.
  await Sentry.flush(2000);

  return runTask('test-error-with-cause', { payload: { id: getQuery(event).id } });
});
