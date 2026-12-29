import * as Sentry from '@sentry/node';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';

const documentCreated = onDocumentCreated('users/{id}', async () => {});
const scheduled = onSchedule('every day 00:00', async () => {
  throw new Error('scheduled function failed');
});

async function run() {
  await documentCreated.run({});
  await scheduled.run({}).catch(() => {});
  await Sentry.flush();
}

run();
