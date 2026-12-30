import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cloudflare-trace-worker',
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      TRACES_SAMPLE_RATE: bindings.text(process.env.TRACES_SAMPLE_RATE ?? ''),
    },
  },
});
