import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-vite-autoinstrument-durableobject-multiple';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      COUNTER_A: bindings.durableObject({ worker: name, exportName: 'CounterA' }),
      COUNTER_B: bindings.durableObject({ worker: name, exportName: 'CounterB' }),
    },
    exports: {
      CounterA: exports.durableObject({ storage: 'sqlite' }),
      CounterB: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
