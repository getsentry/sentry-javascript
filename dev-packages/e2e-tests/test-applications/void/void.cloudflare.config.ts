import { defineConfig } from 'void/config';

export default defineConfig({
  // Only `pages/static.tsx` is static. The other pages opt out in their `.server.ts` file.
  output: 'static',
  cloudflare: {
    name: 'void',
    // A service binding to the Worker itself, so a route can call the named export of `worker.exports.ts` over RPC.
    services: [{ binding: 'GREETING', service: 'void', entrypoint: 'Greeting' }],
    // Void caches pages only with this binding.
    kv_namespaces: [{ binding: 'ISR_CACHE', id: '00000000000000000000000000000000' }],
  },
  worker: {
    compatibility_date: '2026-11-01',
    compatibility_flags: ['nodejs_compat'],
    vars: {
      E2E_TEST_DSN: process.env.E2E_TEST_DSN,
    },
  },
});
