import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { sentryTanstackStart } from '@sentry/tanstackstart-react/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react-swc';
import { nitro } from 'nitro/vite';
import { defineConfig } from 'vite';
import tsConfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [
    tsConfigPaths(),
    tanstackStart(),
    // The TanStack CLI generates this `external` for Nitro.
    nitro({
      preset: 'cloudflare_module',
      compatibilityDate: '2026-06-29',
      rollupConfig: { external: [/^@sentry\//] },
    }),
    // react's vite plugin must come after start's vite plugin
    viteReact(),
    sentryTanstackStart({
      sentryUrl: 'http://localhost:3032',
      authToken: 'fake-auth-token',
      org: 'test-org',
      project: 'test-project',
      release: { name: 'test-release' },
      reactComponentAnnotation: { enabled: true },
      tunnelRoute: '/monitoring',
      // Both Sentry plugins inject the orchestrion snippet, and injecting it twice fails the build.
      buildTimeInstrumentation: false,
    }),
    sentryCloudflareVitePlugin(),
  ],
});
