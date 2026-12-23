import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'durableobject-storage-list';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      SQLITE_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'SqliteDurableObject' }),
      KV_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'KvDurableObject' }),
    },
    exports: {
      SqliteDurableObject: exports.durableObject({ storage: 'sqlite' }),
      KvDurableObject: exports.durableObject({ storage: 'legacy-kv' }),
    },
  },
});
