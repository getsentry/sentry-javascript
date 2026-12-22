import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'prisma-d1-test-worker',
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      DB: bindings.d1({ name: 'test-db', id: '00000000-0000-0000-0000-000000000000' }),
    },
  },
});
