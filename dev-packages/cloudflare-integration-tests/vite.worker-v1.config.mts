import { cloudflare } from '@cloudflare/vite-plugin-v1';
import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { defineConfig } from 'vite';

/** The Vite config of each suite in the `wrangler` project without its own `vite.config.mts`. */
const configPath = process.env.WRANGLER_CONFIG_PATH;

export default defineConfig({
  plugins: [cloudflare({ configPath }), sentryCloudflareVitePlugin({ wranglerConfigPath: configPath })],
});
