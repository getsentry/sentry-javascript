import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-vite-autoinstrument-workerentrypoint';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      // The Worker binds to its own `WorkerEntrypoint` export. The binding names the export, so that the
      // auto-instrument transform can find and wrap it.
      SELF: bindings.worker({ worker: name, exportName: 'GreeterEntrypoint' }),
    },
  },
});
