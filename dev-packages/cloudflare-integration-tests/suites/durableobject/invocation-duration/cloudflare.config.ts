import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'durableobject-invocation-duration';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    tailConsumers: [{ worker: 'durableobject-invocation-duration-tail' }],
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      TEST_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'TestDurableObject' }),
      TAIL: bindings.worker({ worker: 'durableobject-invocation-duration-tail' }),
    },
    exports: {
      TestDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
