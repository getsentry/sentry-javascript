import { cloudflare } from '@cloudflare/vite-plugin';
import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    cloudflare({
      inspectorPort: false,
      // The tail Worker must run in the same workerd process to receive the tail events.
      auxiliaryWorkers: [
        {
          config: {
            name: 'durableobject-invocation-duration-tail',
            compatibilityDate: '2026-08-04',
            entrypoint: './tail.ts',
          },
        },
      ],
    }),
    sentryCloudflareVitePlugin(),
  ],
});
