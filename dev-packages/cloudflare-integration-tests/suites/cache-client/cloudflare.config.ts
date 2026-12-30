import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cache-client-test';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      CACHE_DO: bindings.durableObject({ worker: name, exportName: 'CacheDurableObject' }),
      NO_CACHE_DO: bindings.durableObject({ worker: name, exportName: 'NoCacheDurableObject' }),
    },
    exports: {
      CacheDurableObject: exports.durableObject({ storage: 'sqlite' }),
      NoCacheDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
