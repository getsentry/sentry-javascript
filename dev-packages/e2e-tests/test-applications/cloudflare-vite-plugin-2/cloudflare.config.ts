import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cloudflare-vite-plugin-2',
    compatibilityDate: '2026-11-01',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    env: {
      E2E_TEST_DSN: bindings.text(process.env.E2E_TEST_DSN ?? ''),
    },
    exports: {
      Counter: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
