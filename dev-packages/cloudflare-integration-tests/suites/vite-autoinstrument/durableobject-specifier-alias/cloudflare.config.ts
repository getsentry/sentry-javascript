import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-vite-autoinstrument-durableobject-specifier-alias';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      // The binding names the exported alias (`Counter`). The class is declared as `CounterImpl` and exported
      // with `export { ... as Counter }`.
      COUNTER: bindings.durableObject({ worker: name, exportName: 'Counter' }),
    },
    exports: {
      Counter: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
