import { cloudflare } from '@cloudflare/vite-plugin-v2';
import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { defineConfig } from 'vite';

/** The Vite config of each suite without its own `vite.config.mts`. */
export default defineConfig({
  plugins: [cloudflare({ inspectorPort: false }), sentryCloudflareVitePlugin()],
});
