import { sentryNitro } from '@sentry/node/nitro';
import { sentryVitePlugin } from '@sentry/node/vite';
import { nitro } from 'nitro/vite';
import { defineConfig } from 'vite';

// Used by `vite build` and `vite dev`. The Nitro CLI uses the `rolldown` builder instead, see `package.json`.
export default defineConfig({
  plugins: [
    nitro({
      // Nitro bundles the output of a service again, like the `ssr` service of a framework.
      services: { worker: { entry: './service/worker.ts' } },
      routes: { '/api/test-service': './service/route.ts' },
    }),
    // `with-mock-sentry-sourcemaps-server` runs the mock Sentry server that receives the upload of `vite build`.
    sentryVitePlugin({
      url: 'http://localhost:3032',
      authToken: 'fake-auth-token',
      org: 'test-org',
      project: 'test-project',
      release: { name: 'test-release' },
      telemetry: false,
    }),
    // A mistake that `tests/duplicate-setup.test.ts` checks the warning for.
    ...(process.env.E2E_SENTRY_SETUP === 'both' ? [sentryNitro()] : []),
  ],
});
