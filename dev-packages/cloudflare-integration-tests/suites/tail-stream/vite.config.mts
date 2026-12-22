import { cloudflare } from '@cloudflare/vite-plugin';
import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    cloudflare({
      inspectorPort: false,
      // The producer runs in the same workerd process, because a tail consumer in another process does not receive
      // streaming tail events.
      auxiliaryWorkers: [
        {
          config: {
            name: 'cloudflare-tail-stream-producer',
            compatibilityDate: '2026-08-04',
            entrypoint: './index-producer.ts',
            experimental: { streamingTailConsumers: [{ worker: 'cloudflare-tail-stream-consumer' }] },
          },
        },
      ],
    }),
    sentryCloudflareVitePlugin(),
  ],
});
