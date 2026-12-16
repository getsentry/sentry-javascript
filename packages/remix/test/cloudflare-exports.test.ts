import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import * as cloudflare from '../src/cloudflare';
import * as client from '../src/index.client';

const packageRoot = path.resolve(__dirname, '..');

function resolveRoot(conditions: string[]): string {
  return execFileSync(
    process.execPath,
    [
      ...conditions.map(condition => `--conditions=${condition}`),
      '--input-type=module',
      '-e',
      "console.log(import.meta.resolve('@sentry/remix'))",
    ],
    { cwd: packageRoot, encoding: 'utf8' },
  ).trim();
}

// Cloudflare resolves a bare `@sentry/remix` to the `workerd` entry, where
// it used to get the client build. A name only the client exports would
// break the build of an app that imports it in Worker code.
describe('Cloudflare entry', () => {
  it('is what a bare import resolves to with the conditions Cloudflare bundlers set', () => {
    expect(resolveRoot(['workerd', 'worker', 'browser'])).toMatch(/\/build\/esm\/cloudflare\/index\.js$/);
  });

  it('is not what a browser bundle resolves to', () => {
    expect(resolveRoot(['browser'])).toMatch(/\/build\/esm\/index\.client\.js$/);
  });

  it('exports every name the client entry exports', () => {
    const missing = Object.keys(client).filter(name => !(name in cloudflare));
    expect(missing).toEqual([]);
  });
});
