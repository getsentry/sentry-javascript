import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'managed-tunnel-app-errors',
    compatibilityDate: '2025-06-17',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
    },
  },
});
