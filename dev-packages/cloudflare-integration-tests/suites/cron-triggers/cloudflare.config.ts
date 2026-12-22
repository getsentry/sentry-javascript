import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cloudflare-cron-triggers',
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SERVER_URL: bindings.secret(),
      CACHE_CLIENT: bindings.text(process.env.CACHE_CLIENT ?? ''),
    },
  },
});
