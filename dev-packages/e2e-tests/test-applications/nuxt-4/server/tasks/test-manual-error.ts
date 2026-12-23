import { defineTask } from '#imports';

export default defineTask({
  run: () => {
    throw new Error('This is a manual task error');
  },
});
