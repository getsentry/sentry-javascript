import { expect, test } from '@playwright/test';
import { findAbsolutePathImports } from '@sentry-internal/test-utils';
import * as fs from 'fs';
import * as path from 'path';
import { isDevMode } from './isDevMode';
import { isVinext } from './isVinext';

test.skip(isVinext, 'Checks the build output of Next.js');

test('excludes dependency metadata while preserving application metadata', () => {
  test.skip(isDevMode || process.env.NEXT_PUBLIC_EXCLUDE_APPLICATION_KEY_DEPENDENCIES !== '1');

  const staticDir = path.join(process.cwd(), '.next', 'static');
  const chunks = fs
    .readdirSync(staticDir, { recursive: true })
    .filter(file => String(file).endsWith('.js'))
    .map(file => fs.readFileSync(path.join(staticDir, String(file)), 'utf8'));
  const dependencyChunks = chunks.filter(chunk => chunk.includes('application-key-dependency-error'));
  const applicationChunks = chunks.filter(chunk => chunk.includes('first-party-error'));

  expect(dependencyChunks.length).toBeGreaterThan(0);
  expect(applicationChunks.length).toBeGreaterThan(0);
  for (const chunk of dependencyChunks) {
    expect(chunk).not.toContain('_sentryBundlerPluginAppKey:nextjs-16-e2e');
  }
  for (const chunk of applicationChunks) {
    expect(chunk).toContain('_sentryBundlerPluginAppKey:nextjs-16-e2e');
  }
});

test('emits no absolute-path imports into the server output', () => {
  test.skip(isDevMode, 'Checks production build output');

  const leaks = findAbsolutePathImports({ outputDir: path.join(process.cwd(), '.next', 'server') });

  expect(leaks).toEqual([]);
});

// This app has no `pages` directory, so `withSentryConfig` lets the bundler drop the Pages Router navigation
// instrumentation and its `next/router` import (~80 KB raw).
test('does not ship the Pages Router runtime in the App Router client bundle', () => {
  test.skip(isDevMode, 'Only production builds are tree-shaken');

  const appClientBundle = readBuildFiles(readManifest('build-manifest.json').rootMainFiles);

  // Control: the Sentry client is in these files.
  expect(appClientBundle).toContain('auto.pageload.nextjs.pages_router_instrumentation');

  expect(appClientBundle).not.toContain('auto.navigation.nextjs.pages_router_instrumentation');
  // Only Next.js' Pages Router runtime contains this event name.
  expect(appClientBundle).not.toContain('beforeHistoryChange');
});

// `excludeTracing` defines `__SENTRY_TRACING__` as `false`, so the SDK never creates its tracing integrations. The
// bundler must also be able to drop their code (#27053).
test('does not ship the tracing integrations when tracing is excluded', () => {
  test.skip(process.env.E2E_EXCLUDE_TRACING !== '1', 'Only the exclude tracing variant builds without tracing');

  const appClientBundle = readBuildFiles(readManifest('build-manifest.json').rootMainFiles);
  const { functions } = readManifest('server/middleware-manifest.json');
  const edgeBundle = readBuildFiles(
    Object.values<{ files: string[] }>(functions).flatMap(edgeFunction => edgeFunction.files),
  );

  // Control: the Sentry SDK is in these files.
  expect(appClientBundle).toContain('sentry.javascript.');
  expect(edgeBundle).toContain('sentry.javascript.');

  // The name of `browserTracingIntegration` and an option that only `spanStreamingIntegration` reads.
  expect(appClientBundle).not.toContain('BrowserTracing');
  expect(edgeBundle).not.toContain('flushOnSegmentEnd');
});

function readManifest(file: string) {
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), '.next', file), 'utf8'));
}

function readBuildFiles(files: string[]): string {
  expect(files.length).toBeGreaterThan(0);

  return files.map(file => fs.readFileSync(path.join(process.cwd(), '.next', file), 'utf8')).join('\n');
}
