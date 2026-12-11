'use agent';
import { useModel, useResponseFinish } from '@flue/runtime';

// The hook fails after the model answered, where no caller waits for the error. Flue hands it to
// `onReport()` and the run still settles as done.
export function Reporter() {
  useModel('openrouter/anthropic/claude-haiku-4.5');

  useResponseFinish(() => {
    throw new Error('Intentional flue hook failure');
  });

  return 'You are a helpful assistant. Keep replies short.';
}
