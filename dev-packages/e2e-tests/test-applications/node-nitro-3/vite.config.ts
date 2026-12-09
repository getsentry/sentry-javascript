import { sentryVitePlugin } from '@sentry/node/vite';
import { nitro } from 'nitro/vite';
import { defineConfig } from 'vite';

// Used by `vite build` and `vite dev`. The Nitro CLI uses the `rolldown` builder instead, see `package.json`.
export default defineConfig({
  // No auth token, so nothing is uploaded.
  plugins: [nitro(), sentryVitePlugin({ telemetry: false })],
});
