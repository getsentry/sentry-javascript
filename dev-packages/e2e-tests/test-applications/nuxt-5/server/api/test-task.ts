import { defineHandler, getQuery } from 'nitro/h3';
import { runTask } from 'nitro/task';

export default defineHandler(async event => {
  const { task, scheduled } = getQuery(event);
  const taskName =
    task === 'error' ? 'test-scheduled-error' : task === 'manual' ? 'test-manual-error' : 'test-scheduled-success';
  await runTask(taskName, scheduled === 'true' ? { payload: { scheduledTime: Date.now() } } : undefined).catch(
    () => undefined,
  );
  return { status: 'ok' };
});
