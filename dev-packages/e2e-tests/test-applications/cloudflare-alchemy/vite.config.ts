import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    sentryCloudflareVitePlugin({
      worker: {
        main: 'src/worker.ts',
        name: 'cloudflare-alchemy',
        durableObjects: { COUNTER: 'Counter' },
      },
    }),
  ],
});
