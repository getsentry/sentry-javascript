import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { bindings, defineConfig } from 'cf/config';

/** The Cloudflare config of each suite without its own `cloudflare.config.ts`. The Worker gets the name of the folder. */
export default defineConfig({
  worker: {
    name: basename(process.cwd()),
    compatibilityDate: '2026-08-04',
    entrypoint: './index.ts',
    env: {
      SENTRY_DSN: bindings.secret(),
      // The SDK reads its options from `env` when a suite has no `instrument.server.ts`.
      SENTRY_TRACES_SAMPLE_RATE: !existsSync('instrument.server.ts') && bindings.text('1'),
      SERVER_URL: bindings.secret(),
    },
  },
});
