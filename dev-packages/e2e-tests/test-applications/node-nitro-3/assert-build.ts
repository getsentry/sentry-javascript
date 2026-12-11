import { assertSourceMapUpload, findDebugIdsInFilesWithGlobCharacters } from '@sentry-internal/test-utils';

const SERVER_OUTPUT = '.output/server';

// The app does not set Nitro's `sourcemap`, so the module turns on hidden source maps, uploads them on `compiled`
// and removes them from the output.
assertSourceMapUpload({
  outputDirs: [SERVER_OUTPUT],
  markers: { 'server source': 'SOURCEMAP_MARKER_SERVER' },
  // The upload matches files with a glob, so it skips a file with glob characters in its name, such as `[id].mjs`.
  debugIdsWithoutSourceMap: findDebugIdsInFilesWithGlobCharacters({ outputDir: SERVER_OUTPUT }),
});

console.log('All source map assertions passed!');
