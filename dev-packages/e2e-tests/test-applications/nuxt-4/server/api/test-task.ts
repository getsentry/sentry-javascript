import { runTask } from '#imports';
import { defineEventHandler, getQuery } from 'h3';

export default defineEventHandler(async event => {
  const { task, scheduled } = getQuery(event);
  const taskName =
    task === 'error' ? 'test-scheduled-error' : task === 'manual' ? 'test-manual-error' : 'test-scheduled-success';
  await runTask(taskName, scheduled === 'true' ? { payload: { scheduledTime: Date.now() } } : undefined).catch(
    () => undefined,
  );
  return { status: 'ok' };
});
