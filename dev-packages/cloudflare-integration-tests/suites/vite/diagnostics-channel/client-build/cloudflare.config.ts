import { defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cloudflare-vite-dc-client-build',
    compatibilityDate: '2026-08-04',
    entrypoint,
    // With assets, the Cloudflare Vite plugin builds a browser (`client`) bundle next to the Worker bundle. The
    // orchestrion plugin must not change the client output.
    assets: {},
  },
});
