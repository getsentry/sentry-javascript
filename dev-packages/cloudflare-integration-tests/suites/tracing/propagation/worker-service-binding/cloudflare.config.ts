import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cloudflare-worker-service-binding',
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      ANOTHER_WORKER: bindings.worker({ worker: 'cloudflare-service-binding-sub-worker' }),
    },
  },
});
