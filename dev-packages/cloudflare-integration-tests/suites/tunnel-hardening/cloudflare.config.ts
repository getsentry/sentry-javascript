import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'worker-name',
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      ALLOWED_DSNS: bindings.secret(),
      TUNNEL_PATH: bindings.secret(),
    },
  },
});
