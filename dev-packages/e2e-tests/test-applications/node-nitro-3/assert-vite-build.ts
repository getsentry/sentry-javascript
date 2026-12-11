import { assertSourceMapUpload } from '@sentry-internal/test-utils';

// The app sets neither Vite's `build.sourcemap` nor Nitro's `sourcemap`, so `sentryVitePlugin` turns on hidden source
// maps for Nitro's environment, uploads them and removes them from the output. Chunks without a source map are read
// from `.tmp_debug_ids_without_source_map`, see `vite.config.ts`.
assertSourceMapUpload({
  outputDirs: ['.output/server'],
  markers: { 'server source': 'SOURCEMAP_MARKER_SERVER' },
});

console.log('All source map assertions passed!');
