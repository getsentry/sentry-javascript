// https://nuxt.com/docs/api/configuration/nuxt-config
// The runtime variants set `RUNTIME` for the build, see dev-packages/e2e-tests/README.md.
const runtime = process.env.RUNTIME || 'node';
const cloudflare = runtime === 'cloudflare';

// The SDK reads the cron jobs only in a Vercel build. Only the production build of Nitro for Node acts as one: the
// builds for the other runtimes keep their preset, the Vite server has no Nitro, and in dev this config runs in the
// server process, where `VERCEL` would make the SDK flush after each response.
const vercelBuild = runtime === 'node' && !process.env.E2E_TEST_VITE_SERVER && process.env.TEST_ENV !== 'development';
if (vercelBuild) {
  process.env.VERCEL = '1';
}

// `node:sqlite` is not available on Bun, which has its own SQLite module, and on Cloudflare, which has D1.
function database(name: string, binding: string) {
  if (cloudflare) {
    return { connector: 'cloudflare-d1', options: { bindingName: binding } } as const;
  }
  return { connector: runtime === 'bun' ? 'bun-sqlite' : 'sqlite', options: { name } } as const;
}

export default defineNuxtConfig({
  devtools: { enabled: false },
  compatibilityDate: '2025-07-15',
  imports: { autoImport: false },
  ...(process.env.E2E_TEST_VITE_SERVER && { server: { builder: 'vite' } }),

  routeRules: {
    '/rendering-modes/client-side-only-page': { ssr: false },
    '/rendering-modes/isr-cached-page': { isr: true },
    '/rendering-modes/isr-1h-cached-page': { isr: 3600 },
    '/rendering-modes/swr-cached-page': { swr: true },
    '/rendering-modes/swr-1h-cached-page': { swr: 3600 },
    '/rendering-modes/pre-rendered-page': { prerender: true },
    '/rendering-modes/cdn-cached-route-rule-page': { headers: { 'cdn-cache-control': 'max-age=60' } },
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
    },
  },
  nitro: {
    ...(vercelBuild && {
      // `VERCEL` would otherwise select the Vercel preset.
      preset: 'node-server',
      vercel: { config: { version: 3, crons: [{ path: '/api/cron-nitro-config', schedule: '15 * * * *' }] } },
    }),
    ...(cloudflare && {
      // The Sentry module sets up the SDK from `sentry.cloudflare.config.ts`, because the Nitro preset does not use
      // `sentry.server.config.ts`.
      preset: 'cloudflare_module',
      cloudflare: { nodeCompat: true, deployConfig: false },
    }),
    // Files for one runtime replace their counterpart in the copy of the app for that runtime, see
    // dev-packages/e2e-tests/README.md, and are no routes of their own.
    ignore: ['**/*.cloudflare.ts'],
    ...(process.env.E2E_TEST_CACHE_DRIVER && { cache: { driver: process.env.E2E_TEST_CACHE_DRIVER } }),
    experimental: {
      database: true,
      tasks: true,
    },
    scheduledTasks: { '0 5 * * *': ['test-scheduled-success', 'test-scheduled-error'] },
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
