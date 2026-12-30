import { defineTask } from '#imports';

export default defineTask({
  run: () => {
    throw new Error('This is a scheduled task error');
  },
});
