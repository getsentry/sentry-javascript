/* eslint-disable no-console */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { getPackedTarballs } from '../e2e-tests/lib/packedTarballUtils.mjs';
import { INSTALL_SIZES_FILE_PATH } from './utils/install-size.mjs';

const PACKAGES = ['@sentry/node', '@sentry/aws-serverless'];

const NPM_ARGS = [
  'install',
  // Same result on every machine. pnpm ignores `libc` on macOS, so we use npm.
  '--os=linux',
  '--cpu=x64',
  '--libc=glibc',
  // Do not run third-party code in CI
  '--ignore-scripts',
  '--no-audit',
  '--no-fund',
];

const { values: args } = parseArgs({
  options: {
    // Measure a release from npm, for example `--published 11.25.0`
    published: { type: 'string' },
    output: { type: 'string', default: INSTALL_SIZES_FILE_PATH },
  },
});

const results = Object.fromEntries(PACKAGES.map(name => [name, measureInstall(name, args.published)]));
fs.writeFileSync(args.output, JSON.stringify(results));
console.table(Object.values(results).map(({ name, size, files }) => ({ name, size, files })));

function measureInstall(name, publishedVersion) {
  const tarballs = publishedVersion ? [] : getPackedTarballs();
  const overrides = Object.fromEntries(tarballs.map(tarball => [tarball.name, `file:${tarball.tarballPath}`]));
  const specifier = publishedVersion ?? overrides[name];
  if (!specifier) {
    throw new Error(`No tarball found for ${name}. Run "pnpm run build:tarball" first.`);
  }

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-install-size-'));
  try {
    const manifest = { private: true, dependencies: { [name]: specifier }, overrides };
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify(manifest));
    execFileSync('npm', NPM_ARGS, { cwd: directory, stdio: 'inherit' });

    const { packages } = JSON.parse(fs.readFileSync(path.join(directory, 'package-lock.json'), 'utf8'));
    if (!publishedVersion) {
      assertLocalPackages(packages, packages[`node_modules/${name}`].version);
    }

    return { name, ...measurePackages(directory, Object.keys(packages)) };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * If a tarball is missing, npm silently installs the published package with the same version.
 */
function assertLocalPackages(packages, localVersion) {
  const published = Object.entries(packages)
    .filter(([location, { version, resolved }]) => {
      return location.includes('node_modules/@sentry') && version === localVersion && !resolved?.startsWith('file:');
    })
    .map(([location]) => location);

  if (published.length > 0) {
    throw new Error(`No tarball found for ${published.join(', ')}. Run "pnpm run build:tarball" first.`);
  }
}

/**
 * Adds up file sizes, because disk usage (`du`) depends on the file system.
 */
function measurePackages(directory, locations) {
  const packages = {};
  let size = 0;
  let files = 0;

  for (const location of locations.filter(Boolean)) {
    const packageName = location.split('node_modules/').at(-1);
    for (const fileSize of getFileSizes(path.join(directory, location))) {
      packages[packageName] = (packages[packageName] ?? 0) + fileSize;
      size += fileSize;
      files++;
    }
  }

  return { size, files, packages };
}

/**
 * The lockfile lists packages in nested `node_modules` separately. It also lists optional packages for other platforms,
 * which are not on disk.
 */
function getFileSizes(directory) {
  if (!fs.existsSync(directory)) {
    return [];
  }

  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : getFileSizes(entryPath);
    }
    return entry.isFile() ? [fs.statSync(entryPath).size] : [];
  });
}
