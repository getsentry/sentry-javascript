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
  // Fixed, so that the result does not depend on the machine that measures. This is why we use npm: on macOS, pnpm
  // ignores `libc` and also installs the musl binaries.
  '--os=linux',
  '--cpu=x64',
  '--libc=glibc',
  // Scripts would run third-party code in CI, and would prepare files for this machine instead of the fixed platform.
  '--ignore-scripts',
  '--no-audit',
  '--no-fund',
];

const { values: args } = parseArgs({
  options: {
    // Measures a release from the registry instead of the local tarballs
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
 * The local version is usually also on the registry, so npm silently installs the published package when a tarball is
 * missing.
 */
function assertLocalPackages(packages, localVersion) {
  const published = Object.entries(packages)
    .filter(([location, { version, resolved }]) => {
      return location.includes('node_modules/@sentry') && version === localVersion && !resolved?.startsWith('file:');
    })
    .map(([location]) => location);

  if (published.length > 0) {
    throw new Error(`Not installed from a local tarball: ${published.join(', ')}. Run "pnpm run build:tarball" first.`);
  }
}

/**
 * Adds up file sizes instead of disk usage, because disk usage depends on the block size of the file system.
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
 * Nested `node_modules` are skipped, because the lockfile lists their packages separately. Optional packages for other
 * platforms are in the lockfile, but not on disk.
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
