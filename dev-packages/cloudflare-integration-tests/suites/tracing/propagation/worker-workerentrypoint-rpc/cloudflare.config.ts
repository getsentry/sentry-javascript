import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cloudflare-worker-workerentrypoint-rpc',
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SUB_WORKER: bindings.worker({
        worker: 'cloudflare-worker-workerentrypoint-rpc-sub',
        exportName: 'BindingEntrypoint',
      }),
      SUB_WORKER_NO_PROPAGATION: bindings.worker({
        worker: 'cloudflare-worker-workerentrypoint-rpc-sub',
        exportName: 'NoPropagationEntrypoint',
      }),
      SUB_WORKER_UNINSTRUMENTED: bindings.worker({
        worker: 'cloudflare-worker-workerentrypoint-rpc-sub',
        exportName: 'UninstrumentedEntrypoint',
      }),
    },
  },
});
