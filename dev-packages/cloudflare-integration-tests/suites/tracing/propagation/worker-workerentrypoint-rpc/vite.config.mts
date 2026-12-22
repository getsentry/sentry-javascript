import { cloudflare } from '@cloudflare/vite-plugin';
import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { bindings } from 'cf/config';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    cloudflare({
      inspectorPort: false,
      auxiliaryWorkers: [
        {
          config: {
            name: 'cloudflare-worker-workerentrypoint-rpc-sub',
            compatibilityDate: '2026-08-04',
            entrypoint: './index-sub-worker.ts',
            env: {
              SENTRY_DSN: bindings.secret(),
            },
          },
        },
      ],
    }),
    sentryCloudflareVitePlugin({ autoInstrument: false }),
  ],
});
