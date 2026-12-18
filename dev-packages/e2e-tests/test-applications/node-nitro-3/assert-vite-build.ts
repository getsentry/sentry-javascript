import * as assert from 'node:assert/strict';
import {
  assertSourceMapUpload,
  findDebugIdsInFilesWithGlobCharacters,
  findDebugIdsWithConflictingSourcemaps,
  findFilesWithForeignSourcemaps,
  findFilesWithMultipleDebugIds,
  findInjectedDebugIds,
  getSourcemapSources,
} from '@sentry-internal/test-utils';

const SERVER_OUTPUT = '.output/server';

// The app sets neither Vite's `build.sourcemap` nor Nitro's `sourcemap`, so the Sentry Nitro module turns on Nitro's
// hidden source maps, uploads them on `compiled` and removes them from the output, like with the Nitro CLI.
const { sourcemaps } = assertSourceMapUpload({
  outputDirs: [SERVER_OUTPUT],
  markers: { 'server source': 'SOURCEMAP_MARKER_SERVER', 'service source': 'SOURCEMAP_MARKER_SERVICE' },
  // The upload matches files with a glob, so it skips a file with glob characters in its name, such as `[id].mjs`.
  debugIdsWithoutSourceMap: findDebugIdsInFilesWithGlobCharacters({ outputDir: SERVER_OUTPUT }),
});

// Nitro bundles the output of the `worker` service again. Each file of its output must carry only its own debug ID,
// and its source map must lead through the service's output to the original source.
assert.deepEqual(
  findFilesWithMultipleDebugIds({ outputDir: SERVER_OUTPUT }),
  [],
  `Expected at most one debug ID per file in ${SERVER_OUTPUT}`,
);
assert.deepEqual(
  findFilesWithForeignSourcemaps({ outputDir: SERVER_OUTPUT }, sourcemaps),
  [],
  `Expected the source map uploaded for each file in ${SERVER_OUTPUT} to be generated for that file`,
);
assert.deepEqual(
  findDebugIdsWithConflictingSourcemaps(sourcemaps),
  [],
  'Expected every uploaded debug ID to resolve to exactly one source map',
);

const serverDebugIds = new Set(findInjectedDebugIds({ outputDir: SERVER_OUTPUT }));
const serviceSources = sourcemaps
  .filter(map => map.debugId && serverDebugIds.has(map.debugId))
  .filter(map => map.sourcemap.sourcesContent?.some(source => source?.includes('SOURCEMAP_MARKER_SERVICE')))
  .flatMap(map => getSourcemapSources(map.sourcemap));
assert.ok(
  serviceSources.some(source => source.endsWith('service/worker.ts')),
  `Expected a server source map to resolve to service/worker.ts, got: ${serviceSources.join(', ')}`,
);

console.log('All source map assertions passed!');
