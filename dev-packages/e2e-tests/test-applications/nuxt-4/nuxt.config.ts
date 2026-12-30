import { fileURLToPath } from 'node:url';

// https://nuxt.com/docs/api/configuration/nuxt-config
// The runtime variants set `RUNTIME` for the build, see dev-packages/e2e-tests/README.md.
const runtime = process.env.RUNTIME || 'node';
const cloudflare = runtime === 'cloudflare';

// The SDK reads the cron jobs only in a Vercel build. Only the production build for Node acts as one: the builds for
// the other runtimes keep their preset, and in dev this config runs in the server process, where `VERCEL` would make
// the SDK flush after each response.
const vercelBuild = runtime === 'node' && process.env.TEST_ENV !== 'development';
if (vercelBuild) {
  process.env.VERCEL = '1';
}

// `node:sqlite` is not available on Bun, which has its own SQLite module, and on Cloudflare, which has D1.
function database(name: string, binding: string) {
  if (cloudflare) {
    return { connector: 'cloudflare-d1', options: { bindingName: binding } };
  }
  return { connector: runtime === 'bun' ? 'bun-sqlite' : 'sqlite', options: { name } };
}

export default defineNuxtConfig({
  devtools: { enabled: false },
  compatibilityDate: '2025-06-06',
  imports: { autoImport: false },

  routeRules: {
    '/rendering-modes/client-side-only-page': { ssr: false },
    '/rendering-modes/isr-cached-page': { isr: true },
    '/rendering-modes/isr-1h-cached-page': { isr: 3600 },
    '/rendering-modes/swr-cached-page': { swr: true },
    '/rendering-modes/swr-1h-cached-page': { swr: 3600 },
    '/rendering-modes/pre-rendered-page': { prerender: true },
    '/proxy/nested/user/**': { proxy: '/api/user/**' },
    '/proxy/nested/user/admin/**': { proxy: '/api/user/**' },
    '/proxy/alias/**': { proxy: '/api/user/**' },
    '/proxy/nested/user/exact': { proxy: '/api/user/exact' },
    '/proxy/nested/user/old': { redirect: '/test-param/1234' },
    // Nothing listens on port 1.
    '/proxy/nested/down/**': { proxy: 'http://127.0.0.1:1/**' },
    '/proxy/:id/and-more': { proxy: '/api/user/and-more' },
  },

  modules: ['@pinia/nuxt', '@sentry/nuxt/module'],
  sentry: {
    _experimental: {
      vercelCronsMonitoring: true,
    },
  },
  runtimeConfig: {
    public: {
      sentry: {
        dsn: 'https://public@dsn.ingest.sentry.io/1337',
      },
      traceLifecycle: process.env.E2E_TEST_TRACE_LIFECYCLE,
    },
  },
  nitro: {
    ...(vercelBuild && {
      // `VERCEL` would otherwise select the Vercel preset.
      preset: 'node-server',
      vercel: { config: { version: 3, crons: [{ path: '/api/cron-nitro-config', schedule: '15 * * * *' }] } },
    }),
    ...(cloudflare && {
      // Like `cloudflare_module`, and also exports the `$DurableObject` class from the Worker. The Sentry module sets
      // up the SDK from `sentry.cloudflare.config.ts`, because the Nitro preset does not use `sentry.server.config.ts`.
      preset: 'cloudflare_durable',
      cloudflare: { nodeCompat: true, deployConfig: false },
      // The bundled `mysql` driver pulls in `readable-stream`, whose base `require('stream')` has no
      // usable prototype under Nitro's unenv polyfill (throws `superCtor.prototype ... undefined`).
      // Alias it to workerd's native `node:stream`, which has a real `Readable`.
      alias: { 'readable-stream': 'node:stream' },
    }),
    // Files for one runtime replace their counterpart in the copy of the app for that runtime, see
    // dev-packages/e2e-tests/README.md, and are no routes of their own.
    ignore: ['**/*.cloudflare.ts'],
    // Not in `server/plugins/`: Nitro runs a plugin from this list before the plugins of the modules.
    plugins: [fileURLToPath(new URL('./server/early-plugins/fetch-in-request-hook.ts', import.meta.url))],
    experimental: {
      database: true,
    },
    database: {
      default: database('db', 'DB'),
      users: database('users_db', 'USERS_DB'),
      analytics: database('analytics_db', 'ANALYTICS_DB'),
    },
    storage: {
      'test-storage': {
        driver: 'memory',
      },
    },
  },
});
