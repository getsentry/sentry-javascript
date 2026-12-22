import { bindings, defineConfig, exports, triggers } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-durable-objects';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    triggers: [triggers.scheduled({ schedule: '* * * * *' }), triggers.queue({ name: 'my-queue' })],
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      MY_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'MyDurableObject' }),
      MY_QUEUE: bindings.queue({ name: 'my-queue' }),
    },
    exports: {
      MyDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
