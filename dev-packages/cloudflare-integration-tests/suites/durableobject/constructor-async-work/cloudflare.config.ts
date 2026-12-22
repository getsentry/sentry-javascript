import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'durableobject-constructor-async-work-worker';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      BLOCK_CONCURRENCY_DURABLE_OBJECT: bindings.durableObject({
        worker: name,
        exportName: 'BlockConcurrencyDurableObject',
      }),
      ASYNC_METHOD_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'AsyncMethodDurableObject' }),
    },
    exports: {
      BlockConcurrencyDurableObject: exports.durableObject({ storage: 'sqlite' }),
      AsyncMethodDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
