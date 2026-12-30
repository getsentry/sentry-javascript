import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-vite-autoinstrument-durableobject-mixed';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      MANUAL: bindings.durableObject({ worker: name, exportName: 'Manual' }),
      AUTO: bindings.durableObject({ worker: name, exportName: 'Auto' }),
    },
    exports: {
      Manual: exports.durableObject({ storage: 'sqlite' }),
      Auto: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
