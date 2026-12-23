import { cloudflare } from '@cloudflare/vite-plugin-v1';
import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [cloudflare(), sentryCloudflareVitePlugin()],
});
