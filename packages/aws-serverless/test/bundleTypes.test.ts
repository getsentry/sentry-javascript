import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bundleTypes } from '../scripts/vendorTypes';

describe('bundleTypes', () => {
  let packagesDir: string;
  let typesDir: string;

  function write(file: string, content: string): void {
    fs.mkdirSync(path.dirname(path.join(packagesDir, file)), { recursive: true });
    fs.writeFileSync(path.join(packagesDir, file), content);
  }

  function read(file: string): string {
    return fs.readFileSync(path.join(typesDir, file), 'utf8');
  }

  beforeEach(() => {
    packagesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-types-'));
    typesDir = path.join(packagesDir, 'aws-serverless/build/npm/types');

    write(
      'node/package.json',
      JSON.stringify({
        exports: {
          '.': { types: './build/types/index.d.ts' },
          './esbuild': { import: { types: './build/types/bundler-plugin/esbuild.d.ts' } },
        },
      }),
    );
    write(
      'node/build/types/index.d.ts',
      [
        "import type { Client } from '@sentry/core';",
        "export * from './sdk';",
        '/**',
        ' * @example',
        " * import * as Sentry from '@sentry/node';",
        ' */',
        "export declare const x: typeof import('@sentry/server-utils').y;",
        '//# sourceMappingURL=index.d.ts.map',
      ].join('\n'),
    );
    write('node/build/types/sdk.d.ts', 'export declare function init(): void;');
    write('node/build/types/bundler-plugin/esbuild.d.ts', "import type { E } from '../sdk.js';\nexport type P = E;");
    write('node/build/types/unused.d.ts', 'export {};');
    write('server-utils/package.json', JSON.stringify({ exports: { '.': { types: './build/types/index.d.ts' } } }));
    write('server-utils/build/types/index.d.ts', 'export declare const y: number;');
  });

  afterEach(() => {
    fs.rmSync(packagesDir, { recursive: true, force: true });
  });

  it('copies the reached declarations and points every import at the copies', () => {
    write(
      'aws-serverless/build/npm/types/index.d.ts',
      [
        "export * from '@sentry/node';",
        "export type { P } from '@sentry/node/esbuild';",
        "declare module '@sentry/node' {}",
        "export type { Event } from '@sentry/core';",
      ].join('\n'),
    );
    write('aws-serverless/build/npm/types/lib/handler.d.ts', "import type { init } from '@sentry/node';");

    expect(bundleTypes(typesDir, packagesDir)).toBe(4);

    expect(read('index.d.ts')).toBe(
      [
        "export * from './vendored/node/index';",
        "export type { P } from './vendored/node/bundler-plugin/esbuild';",
        "declare module './vendored/node/index' {}",
        "export type { Event } from '@sentry/core';",
      ].join('\n'),
    );
    expect(read('lib/handler.d.ts')).toBe("import type { init } from '../vendored/node/index';");
    expect(read('vendored/node/index.d.ts')).toBe(
      [
        "import type { Client } from '@sentry/core';",
        "export * from './sdk';",
        '/**',
        ' * @example',
        " * import * as Sentry from '@sentry/node';",
        ' */',
        "export declare const x: typeof import('../server-utils/index').y;",
        '',
      ].join('\n'),
    );
    expect(read('vendored/node/bundler-plugin/esbuild.d.ts')).toBe(
      "import type { E } from '../sdk';\nexport type P = E;",
    );
    expect(fs.existsSync(path.join(typesDir, 'vendored/server-utils/index.d.ts'))).toBe(true);
    expect(fs.existsSync(path.join(typesDir, 'vendored/node/unused.d.ts'))).toBe(false);
  });

  it('fails when an import that it cannot rewrite still points at a bundled package', () => {
    write('aws-serverless/build/npm/types/index.d.ts', '/// <reference types="@sentry/node" />\nexport {};');

    expect(() => bundleTypes(typesDir, packagesDir)).toThrow('"@sentry/node" in');
  });
});
