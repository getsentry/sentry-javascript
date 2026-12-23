import { test } from '@playwright/test';
import { assertSourceMapUpload } from '@sentry-internal/test-utils';
import { EXISTING_WORKER, RUNTIME } from './constants';

test.skip(RUNTIME !== 'cloudflare' || EXISTING_WORKER, 'Only the Worker build uploads source maps of these routes');

// Void removes the source text from the source maps of a Worker by default.
test('uploads the source text of a Void Worker and deploys no source maps', () => {
  assertSourceMapUpload({
    outputDirs: ['dist/ssr'],
    strippedDirs: ['dist', '.cloudflare/output'],
    markers: { 'Worker source': 'SOURCEMAP_MARKER_WORKER' },
  });
});
