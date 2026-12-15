import { defineTask } from 'nitro/task';

export default defineTask({
  meta: { name: 'test-error-ignored' },
  run: () => {
    throw new Error('Ignored task error');
  },
});
