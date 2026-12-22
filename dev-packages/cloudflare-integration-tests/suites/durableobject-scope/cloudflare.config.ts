import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'durable-object-scope-test';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      SCOPE_DO: bindings.durableObject({ worker: name, exportName: 'ScopeDurableObject' }),
    },
    exports: {
      ScopeDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
