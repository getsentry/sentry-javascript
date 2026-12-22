import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cloudflare-worker-worker-do-rpc',
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SUB_WORKER: bindings.worker({ worker: 'cloudflare-worker-worker-do-rpc-sub' }),
    },
  },
});
