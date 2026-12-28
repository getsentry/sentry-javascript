import { sentryVitePlugin } from '@sentry/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Upload, debug IDs, releases and telemetry are off, so the plugin only
// runs the React Router auto-instrumentation.
export default defineConfig({
  plugins: [
    react(),
    sentryVitePlugin({
      telemetry: false,
      sourcemaps: { upload: false, injectDebugIds: false },
      release: { create: false, inject: false, finalize: false },
      autoInstrument: { reactRouter: true },
    }),
  ],
  envPrefix: 'PUBLIC_',
});
