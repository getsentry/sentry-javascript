import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'durableobject-rpc-without-trace-worker';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      TEST_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'TestDurableObject' }),
    },
    exports: {
      TestDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
