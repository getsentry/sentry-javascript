import { bindings, defineConfig, defineWorker } from 'cf/config';

export default defineConfig({
  worker: defineWorker({
    name: 'vinext-cf-workers',
    entrypoint: './worker/index.ts',
    compatibilityDate: '2026-09-19',
    compatibilityFlags: ['nodejs_compat'],
    env: {
      ASSETS: bindings.assets(),
      E2E_TEST_DSN: bindings.text(process.env.E2E_TEST_DSN ?? ''),
    },
  }),
});
