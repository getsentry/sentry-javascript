import { defineTask } from 'nitro/task';

export default defineTask({
  run: () => {
    throw new Error('This is a scheduled task error');
  },
});
