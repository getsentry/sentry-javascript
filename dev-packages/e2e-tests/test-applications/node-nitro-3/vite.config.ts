import * as fs from 'node:fs';
import { sentryVitePlugin } from '@sentry/node/vite';
import { nitro } from 'nitro/vite';
import { defineConfig } from 'vite';

// Rolldown emits no map for chunks without mappable source (e.g. its runtime chunk), so their debug IDs can't be
// uploaded. Recorded before the bundler plugin removes the maps from the bundle.
function recordChunksWithoutSourceMap() {
  return {
    name: 'record-chunks-without-source-map',
    apply: 'build' as const,
    enforce: 'post' as const,
    generateBundle: {
      order: 'pre' as const,
      handler(_options: unknown, bundle: Record<string, { type: string; fileName: string; code?: string }>) {
        for (const output of Object.values(bundle)) {
          if (output.type !== 'chunk' || !output.code || bundle[`${output.fileName}.map`]) {
            continue;
          }
          for (const match of output.code.matchAll(/sentry-dbid-([\da-f-]{36})/gi)) {
            fs.appendFileSync('.tmp_debug_ids_without_source_map', `${match[1]!.toLowerCase()}\n`);
          }
        }
      },
    },
  };
}

// Used by `vite build` and `vite dev`. The Nitro CLI uses the `rolldown` builder instead, see `package.json`.
export default defineConfig({
  plugins: [
    nitro({
      // Nitro bundles the output of a service again, like the `ssr` service of a framework.
      services: { worker: { entry: './service/worker.ts' } },
      routes: { '/api/test-service': './service/route.ts' },
    }),
    // `with-mock-sentry-sourcemaps-server` runs the mock Sentry server that receives the upload of `vite build`.
    sentryVitePlugin({
      url: 'http://localhost:3032',
      authToken: 'fake-auth-token',
      org: 'test-org',
      project: 'test-project',
      release: { name: 'test-release' },
      telemetry: false,
    }),
    recordChunksWithoutSourceMap(),
  ],
});
