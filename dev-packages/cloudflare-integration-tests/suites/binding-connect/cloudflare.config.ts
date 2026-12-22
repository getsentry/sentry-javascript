import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'binding-connect-worker';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      CONNECT_DO: bindings.durableObject({ worker: name, exportName: 'ConnectDurableObject' }),
      SELF: bindings.worker({ worker: name }),
    },
    exports: {
      ConnectDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
