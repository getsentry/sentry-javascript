import { cloudflare } from '@cloudflare/vite-plugin';
import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  // Auto-instrumentation enables RPC trace propagation for the Worker's own bindings.
  plugins: [cloudflare({ inspectorPort: false }), sentryCloudflareVitePlugin({ autoInstrument: false })],
});
