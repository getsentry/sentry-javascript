import { sentryVitePlugin } from '@sentry/node/vite';
import { nitro } from 'nitro/vite';
import { defineConfig } from 'vite';

// The tunnel's base path comes from Nitro's `baseURL`: `serveTunnelIntegration()` in `sentry.server.config.ts` sets none.
export default defineConfig({
  plugins: [nitro({ serverDir: './server', baseURL: '/app/' }), sentryVitePlugin({ telemetry: false })],
});
