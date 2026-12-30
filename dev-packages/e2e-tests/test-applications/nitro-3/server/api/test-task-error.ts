import { defineHandler, getQuery } from 'nitro/h3';
import { runTask } from 'nitro/task';

export default defineHandler(async event => {
  const scheduled = getQuery(event).scheduled === 'true';
  // Catch the error so that only the task instrumentation can report it, not the `error` hook.
  await runTask('test-error', scheduled ? { payload: { scheduledTime: Date.now() } } : undefined).catch(
    () => undefined,
  );
  return { status: 'ok' };
});
