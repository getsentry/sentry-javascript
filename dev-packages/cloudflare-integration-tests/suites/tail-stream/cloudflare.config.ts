import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cloudflare-tail-stream-consumer',
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      PRODUCER: bindings.worker({ worker: 'cloudflare-tail-stream-producer' }),
    },
  },
});
