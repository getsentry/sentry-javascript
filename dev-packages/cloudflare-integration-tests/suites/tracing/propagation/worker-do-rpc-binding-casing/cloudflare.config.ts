import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-worker-do-rpc-binding-casing';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      MY_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'MyDurableObject' }),
      SVC_ALPHA: bindings.durableObject({ worker: name, exportName: 'MyDurableObject' }),
      SVC_BETA: bindings.durableObject({ worker: name, exportName: 'MyDurableObject' }),
    },
    exports: {
      MyDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
