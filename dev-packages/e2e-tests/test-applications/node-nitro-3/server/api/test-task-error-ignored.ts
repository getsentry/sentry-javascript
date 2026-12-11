import { defineHandler } from 'nitro/h3';
import { runTask } from 'nitro/task';

export default defineHandler(async () => {
  // Catch the error so that only the task instrumentation could report it, not the `error` hook.
  await runTask('test-error-ignored').catch(() => undefined);
  return { status: 'ok' };
});
