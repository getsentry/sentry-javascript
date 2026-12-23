import { defineConfig } from 'void/config';

// Void uses the entry of `cloudflare.main` only when the app has none of the Void conventions (`routes/`,
// `pages/`, `middleware/`, `durable-objects/`, `workflows/`, `worker.exports.ts`), so the build command deletes them.
export default defineConfig({
  cloudflare: {
    main: 'existing-worker.ts',
    compatibility_date: '2026-11-01',
    compatibility_flags: ['nodejs_compat'],
    durable_objects: { bindings: [{ name: 'COUNTER', class_name: 'Counter' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['Counter'] }],
    vars: {
      E2E_TEST_DSN: process.env.E2E_TEST_DSN,
    },
  },
});
