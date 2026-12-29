import { fileURLToPath } from 'node:url';
import { defineConfig } from 'nitro';
import { sentryNitro } from './sentry-nitro.ts';

// `E2E_SENTRY_SETUP=vite` sets Sentry up with `sentryVitePlugin` alone, see `vite.config.ts`.
export default defineConfig({
  modules:
    process.env.E2E_SENTRY_SETUP === 'vite'
      ? []
      : [
          // `with-mock-sentry-sourcemaps-server` in the build script starts the mock Sentry server that receives the upload.
          sentryNitro({
            sentryUrl: 'http://localhost:3032',
            authToken: 'fake-auth-token',
            org: 'test-org',
            project: 'test-project',
            release: { name: 'test-release' },
            debug: true,
          }),
        ],
  // The prerenderer runs the server on Node, also in the Deno builds, where `init()` from `@sentry/deno` throws.
  prerender: { routes: ['/api/test-prerender'] },
  devServer: { runner: process.env.E2E_DEV_RUNNER },
  experimental: { tasks: true },
  // Nitro's default in-memory cache does not go through unstorage, which publishes the channels for cache spans.
  cache: { driver: 'kv' },
  routes: {
    '/api/arm-scheduled-error': './server/api/arm-scheduled-error.ts',
    '/api/flush': './server/api/flush.ts',
    '/api/test-cache': './server/api/test-cache.ts',
    '/api/test-error': './server/api/test-error.ts',
    '/api/test-error-400': './server/api/test-error-400.ts',
    '/api/test-error-ignored': './server/api/test-error-ignored.ts',
    '/api/test-generic-pool': './server/api/test-generic-pool.ts',
    '/api/test-param/:id': './server/api/test-param/[id].ts',
    '/api/test-param-error/:id': './server/api/test-param-error/[id].ts',
    '/api/test-prerender': './server/api/test-prerender.ts',
    '/api/test-static': './server/api/test-static.ts',
    '/api/test-task-error': './server/api/test-task-error.ts',
    '/api/test-task-error-ignored': './server/api/test-task-error-ignored.ts',
  },
  // Nitro resolves task handlers from where the build runs, unlike route handlers.
  tasks: {
    'test-error': { handler: fileURLToPath(new URL('./server/tasks/test-error.ts', import.meta.url)) },
    'test-error-ignored': {
      handler: fileURLToPath(new URL('./server/tasks/test-error-ignored.ts', import.meta.url)),
    },
    'test-scheduled-error': {
      handler: fileURLToPath(new URL('./server/tasks/test-scheduled-error.ts', import.meta.url)),
    },
  },
  scheduledTasks: { '* * * * * *': ['test-scheduled-error'] },
  plugins: ['./server/plugins/plugin-init-error.ts'],
});
