import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from '../error/index.ts' with { type: 'cf-worker' };

const name = 'durableobject-error-enhanced-serialization-worker';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      TEST_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'TestDurableObject' }),
    },
    exports: {
      TestDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
