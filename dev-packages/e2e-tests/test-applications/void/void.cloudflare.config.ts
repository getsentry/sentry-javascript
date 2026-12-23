import { defineConfig } from 'void/config';

export default defineConfig({
  cloudflare: {
    name: 'void',
    // A service binding to the Worker itself, so a route can call the named export of `worker.exports.ts` over RPC.
    services: [{ binding: 'GREETING', service: 'void', entrypoint: 'Greeting' }],
  },
  worker: {
    compatibility_date: '2026-11-01',
    compatibility_flags: ['nodejs_compat'],
    vars: {
      E2E_TEST_DSN: process.env.E2E_TEST_DSN,
    },
  },
});
