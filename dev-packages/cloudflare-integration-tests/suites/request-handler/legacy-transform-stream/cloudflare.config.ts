import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'worker-name',
    compatibilityDate: '2022-10-31',
    compatibilityFlags: ['streams_enable_constructors'],
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
    },
  },
});
