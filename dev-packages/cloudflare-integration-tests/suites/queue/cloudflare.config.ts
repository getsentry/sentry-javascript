import { bindings, defineConfig, triggers } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'worker-name',
    compatibilityDate: '2026-08-04',
    entrypoint,
    triggers: [triggers.queue({ name: 'test-queue', maxBatchTimeout: 1, maxRetries: 0 })],
    env: {
      SENTRY_DSN: bindings.secret(),
      MY_QUEUE: bindings.queue({ name: 'test-queue' }),
    },
  },
});
