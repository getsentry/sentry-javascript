import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, onTestFinished } from 'vitest';
import { measureNextjsOutput } from '../dev-packages/size-limit-gh-action/utils/nextjs-size.mjs';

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
});
