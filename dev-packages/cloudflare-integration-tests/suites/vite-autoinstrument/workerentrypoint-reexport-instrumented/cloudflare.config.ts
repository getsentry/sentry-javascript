import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-vite-autoinstrument-workerentrypoint-reexport';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      // The Worker binds to its own `WorkerEntrypoint` export. The binding names the export, which is how the
      // auto-instrument transform knows to wrap the re-exported binding at all.
      SELF: bindings.worker({ worker: name, exportName: 'GreeterEntrypoint' }),
    },
  },
});
