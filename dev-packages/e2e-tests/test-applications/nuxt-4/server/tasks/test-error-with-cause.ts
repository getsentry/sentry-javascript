import { defineTask } from '#imports';

export default defineTask({
  run: ({ payload }) => {
    // Not an `Error`, like the `TypeError` of a failed `fetch`: the SDK already drops a second event of the same type.
    throw new TypeError(`Task error with a cause ${payload.id}`, { cause: new Error('Cause of the task error') });
  },
});
