import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'durableobject-error-worker';

export default defineConfig({
  worker: {
    name,
    // From `2026-04-21`, `enhanced_error_serialization` keeps the `__sentry_captured__` property on an error that a
    // Durable Object throws, so the calling Worker does not report it again. This suite covers the older behavior,
    // and `error-enhanced-serialization` covers the newer one.
    compatibilityDate: '2025-06-17',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      TEST_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'TestDurableObject' }),
    },
    exports: {
      TestDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
