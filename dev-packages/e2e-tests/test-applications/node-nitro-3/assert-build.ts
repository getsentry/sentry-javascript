import { assertSourceMapUpload } from '@sentry-internal/test-utils';

const SERVER_OUTPUT = '.output/server';

// The app does not set Nitro's `sourcemap`, so the module turns on hidden source maps, uploads them on `compiled`
// and removes them from the output.
assertSourceMapUpload({
  outputDirs: [SERVER_OUTPUT],
  markers: { 'server source': 'SOURCEMAP_MARKER_SERVER' },
});

console.log('All source map assertions passed!');
