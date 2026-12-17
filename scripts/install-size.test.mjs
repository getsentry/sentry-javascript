import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { formatInstallSizeReport } from '../dev-packages/size-limit-gh-action/utils/install-size.mjs';
import { assertLocalPackages, measurePackages } from '../dev-packages/size-limit-gh-action/utils/measure-packages.mjs';

const MIB = 1024 * 1024;

function createInstall(packages, files = 4921) {
  const size = Object.values(packages).reduce((sum, packageSize) => sum + packageSize, 0);
  return { name: '@sentry/node', size, files, packages };
}

function getRow(report) {
  return report
    .join('\n')
    .split('\n')
    .find(line => line.startsWith('| @sentry/node'))
    .split('|')
    .slice(2, -1)
    .map(cell => cell.trim());
}

describe('formatInstallSizeReport', () => {
  const install = createInstall({ '@sentry/core': 4 * MIB, glob: 2 * MIB });
  const base = { '@sentry/node': install };

  it.for([
    ['no change', base, install, ['6 MiB', '-', '-', '4921']],
    ['a smaller install', base, createInstall({ glob: 3 * MIB }, 5657), ['3 MiB', '-50%', '-3 MiB', '5657 (+736)']],
    ['exactly 1 MiB more', base, createInstall({ glob: 7 * MIB }), ['7 MiB', '+16.67%', '+1 MiB', '4921']],
    ['over 1 MiB more', base, createInstall({ glob: 9 * MIB }), ['9 MiB', '+50%', '+3 MiB ⚠️', '4921']],
    ['a package that the base run did not measure', {}, install, ['6 MiB', 'added', 'added', '4921']],
    ['no base run', undefined, install, ['6 MiB', '-', '-', '4921']],
  ])('shows the row for %s', ([, baseSizes, current, expected]) => {
    expect(getRow(formatInstallSizeReport(baseSizes, { '@sentry/node': current }))).toEqual(expected);
  });

  it('names each package that grew once, also when several installs contain it', () => {
    const grown = createInstall({ '@sentry/core': 7 * MIB, glob: 1 * MIB });

    const report = formatInstallSizeReport(
      { '@sentry/node': install, '@sentry/aws-serverless': install },
      { '@sentry/node': grown, '@sentry/aws-serverless': { ...grown, name: '@sentry/aws-serverless' } },
    );

    expect(report[1]).toBe('⚠️ Grew the most: `@sentry/core` (+3 MiB)');
  });

  it('reports a failed measurement without a table', () => {
    expect(formatInstallSizeReport(base, undefined)).toEqual([
      '### Install size',
      'Measurement failed. See the log of the Size Check job.',
    ]);
  });
});

describe('measurePackages', () => {
  it('counts nested packages once and skips packages that are not on disk', () => {
    const directory = mkdtempSync(join(tmpdir(), 'install-size-test-'));
    onTestFinished(() => rmSync(directory, { recursive: true }));
    const files = {
      'node_modules/@sentry/node/build/index.js': 100,
      'node_modules/glob/index.js': 10,
      'node_modules/@sentry/node/node_modules/glob/index.js': 5,
    };
    Object.entries(files).forEach(([file, size]) => {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      writeFileSync(join(directory, file), 'x'.repeat(size));
    });

    const result = measurePackages(directory, [
      '',
      'node_modules/@sentry/node',
      'node_modules/@sentry/node/node_modules/glob',
      'node_modules/glob',
      'node_modules/@oxc-parser/binding-win32-x64-msvc',
    ]);

    expect(result).toEqual({ size: 115, files: 3, packages: { '@sentry/node': 100, glob: 15 } });
  });
});

describe('assertLocalPackages', () => {
  const local = { version: '11.27.0', resolved: 'file:/repo/packages/node/sentry-node-11.27.0.tgz' };
  const conventions = {
    version: '0.38.0',
    resolved: 'https://registry.npmjs.org/@sentry/conventions/-/conventions-0.38.0.tgz',
  };

  it('accepts local tarballs and Sentry packages from other repositories', () => {
    const packages = { 'node_modules/@sentry/node': local, 'node_modules/@sentry/conventions': conventions };

    expect(() => assertLocalPackages(packages, '11.27.0')).not.toThrow();
  });

  it('throws when npm installed the published package instead of a local tarball', () => {
    const published = { version: '11.27.0', resolved: 'https://registry.npmjs.org/@sentry/core/-/core-11.27.0.tgz' };
    const packages = { 'node_modules/@sentry/node': local, 'node_modules/@sentry/core': published };

    expect(() => assertLocalPackages(packages, '11.27.0')).toThrow('No tarball found for node_modules/@sentry/core.');
  });
});
