import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { nitro } from 'nitro/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    nitro({
      preset: 'cloudflare_module',
      compatibilityDate: '2026-06-29',
      serverDir: './server',
      // With a `server.ts`, Nitro builds the Worker from a generated entry that also exports what `server.ts` exports.
      serverEntry: process.env.E2E_SERVER_ENTRY ? './server.ts' : false,
      // The TanStack CLI generates this for its Nitro template.
      rollupConfig: { external: [/^@sentry\//] },
      // The default cache driver publishes no tracing channel events.
      cache: { driver: 'kv' },
      experimental: { database: true },
      database: { default: { connector: 'cloudflare-d1', options: { bindingName: 'DB' } } },
      cloudflare: {
        wrangler: {
          name: 'cloudflare-nitro-3',
          d1_databases: [{ binding: 'DB', database_name: 'db', database_id: '00000000-0000-0000-0000-000000000001' }],
          durable_objects: { bindings: [{ name: 'NITRO_DO', class_name: '$DurableObject' }] },
          migrations: [{ tag: 'v1', new_sqlite_classes: ['$DurableObject'] }],
        },
      },
    }),
    sentryCloudflareVitePlugin(),
  ],
});
