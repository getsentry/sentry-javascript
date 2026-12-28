import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

function readBundle(outputDir: string, extension: string): string {
  const bundleDir = path.join(process.cwd(), '.output', outputDir);

  return readdirSync(bundleDir, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith(extension))
    .map(file => readFileSync(path.join(bundleDir, file), 'utf8'))
    .join('\n');
}

test.describe('Orchestrion build-time injection', () => {
  const serverBundle = readBundle('server', '.mjs');
  const clientBundle = readBundle('public', '.js');

  test('force-bundles instrumented dependencies', () => {
    expect(serverBundle).not.toMatch(/(from\s*["']mysql["']|require\(["']mysql["']\))/);
  });

  test('injects diagnostics-channel publishers into the server build', () => {
    expect(serverBundle).toContain('__SENTRY_ORCHESTRION__');
    // Each transformed module carries the module-injected snippet that records it
    // on the global marker (and registers its subscriber factory) when evaluated.
    expect(serverBundle).toContain('orchestrionModuleInjected');
    expect(serverBundle).toMatch(/tracingChannel\(["']orchestrion:mysql:query["']\)/);
  });

  test('does not inject diagnostics-channel publishers into the client build', () => {
    expect(clientBundle).not.toContain('__SENTRY_ORCHESTRION__');
    expect(clientBundle).not.toMatch(/orchestrion:/);
  });
});
