import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-vite-autoinstrument-combination-entrypoint-do-manual-mixed';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      COUNTER: bindings.durableObject({ worker: name, exportName: 'Counter' }),
      // The Worker binds to its own `WorkerEntrypoint` export. The binding names the export, so that the
      // auto-instrument transform can find and wrap it.
      SELF: bindings.worker({ worker: name, exportName: 'GreeterEntrypoint' }),
    },
    exports: {
      Counter: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
