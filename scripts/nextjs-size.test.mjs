import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  measureNextjsOutput,
  NEXTJS_SIZE_CHECKS,
  NEXTJS_SIZE_SCENARIOS,
} from '../dev-packages/size-limit-gh-action/utils/nextjs-size.mjs';
import { getSizeIncreases, parseResults } from '../dev-packages/size-limit-gh-action/utils/results.mjs';

function createOutput(files, chunks) {
  const directory = mkdtempSync(join(tmpdir(), 'nextjs-size-test-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'build-manifest.json'), JSON.stringify({ rootMainFiles: files }));
  for (const [file, contents] of Object.entries(chunks)) {
    mkdirSync(join(directory, 'static/chunks'), { recursive: true });
    writeFileSync(join(directory, file), contents);
  }
  return directory;
}

describe('Next.js initial client size', () => {
  it('counts shared JavaScript once and compresses each downloaded file separately', () => {
    const sdk = 'sentry.javascript.nextjs;'.repeat(100);
    const runtime = 'framework runtime;'.repeat(100);
    const directory = createOutput(
      ['static/chunks/sdk.js', 'static/chunks/runtime.js', 'static/chunks/sdk.js', 'static/chunks/style.css'],
      {
        'static/chunks/sdk.js': sdk,
        'static/chunks/runtime.js': runtime,
        'static/chunks/unused-page.js': 'page-only code'.repeat(1000),
      },
    );
    const [gzip, raw] = measureNextjsOutput(directory);

    expect(raw.size).toBe(Buffer.byteLength(sdk + runtime));
    expect(gzip.size).toBe(gzipSync(sdk, { level: 9 }).length + gzipSync(runtime, { level: 9 }).length);
  });

  it('rejects a build without Sentry instead of reporting a deceptively small bundle', () => {
    const directory = createOutput(['static/chunks/runtime.js'], { 'static/chunks/runtime.js': 'framework' });
    expect(() => measureNextjsOutput(directory)).toThrow('Sentry is missing');
  });

  it('rejects a missing initial client manifest', () => {
    expect(() => measureNextjsOutput(createOutput([], {}))).toThrow('no initial client files');
  });

  it('applies the existing gzip limit and permits the first baseline to be added', () => {
    const [gzip, raw] = NEXTJS_SIZE_CHECKS;
    const base = parseResults(JSON.stringify([{ name: gzip.name, size: 1000 }]));
    const current = parseResults(
      JSON.stringify([
        { name: gzip.name, size: 8000 },
        { name: raw.name, size: 30000 },
      ]),
    );

    expect(getSizeIncreases(base, current, NEXTJS_SIZE_CHECKS)).toEqual([{ name: gzip.name, increase: 7000 }]);
    expect(getSizeIncreases({}, current, NEXTJS_SIZE_CHECKS)).toEqual([]);
  });

  it('reports all three scenarios and only gates their gzip increases', () => {
    const directory = createOutput(['static/chunks/sdk.js'], { 'static/chunks/sdk.js': 'sentry.javascript.nextjs' });
    const results = NEXTJS_SIZE_SCENARIOS.flatMap(scenario => measureNextjsOutput(directory, scenario));
    const current = parseResults(JSON.stringify(results));
    const base = Object.fromEntries(results.map(({ name, size }) => [name, { name, size: size - 501 }]));

    expect(results).toHaveLength(6);
    expect(getSizeIncreases(base, current, NEXTJS_SIZE_CHECKS).map(({ name }) => name)).toEqual(
      NEXTJS_SIZE_SCENARIOS.map(({ name }) => name),
    );
  });
});
