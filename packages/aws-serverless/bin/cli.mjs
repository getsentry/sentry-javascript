#!/usr/bin/env node
/* oxlint-disable no-console */
// The package must keep one bin target: `npx @sentry/aws-serverless` can only pick an executable if every bin
// points at the same file. Add new commands as flags of this file.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';

const BUILD_TOOLING_PACKAGE = '@sentry/bundler-plugins';

const USAGE = `Usage: npx @sentry/aws-serverless --prune [--dir <path>] [--dry-run]

Removes the build tooling that the Sentry SDK installs but does not load at runtime
(${BUILD_TOOLING_PACKAGE} and the packages that only it needs) from node_modules.
Run it on the directory that you deploy, after the install and before you package it.

Options:
  --prune      Remove the packages
  --dir        Directory that contains node_modules (default: current directory)
  --dry-run    Print the packages, do not delete them
  --help       Show this message
`;

function readManifest(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

function resolveDependency(fromDir, name, root) {
  let dir = fromDir;
  while (true) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (dir === root || parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

/**
 * Returns each installed package that the project can reach, keyed by its real path. The value has all paths
 * through which the package was found, because pnpm links one package into many `node_modules` directories.
 */
function collectReachablePackages(root, isIgnoredEdge) {
  const packages = new Map();
  const queue = [root];

  while (queue.length) {
    const dir = queue.pop();
    const manifest = readManifest(dir);
    if (!manifest) {
      continue;
    }

    const dependencies = Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
      ...(dir === root ? manifest.devDependencies : undefined),
    });

    for (const name of dependencies) {
      if (dir !== root && isIgnoredEdge(manifest.name, name)) {
        continue;
      }
      const link = resolveDependency(dir, name, root);
      if (!link) {
        continue;
      }
      const real = fs.realpathSync(link);
      const links = packages.get(real);
      if (links) {
        links.add(link);
      } else {
        packages.set(real, new Set([link]));
        queue.push(real);
      }
    }
  }

  return packages;
}

function directorySize(dir) {
  let size = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    size += entry.isDirectory() ? directorySize(entryPath) : fs.lstatSync(entryPath).size;
  }
  return size;
}

function removeBrokenLinks(dir) {
  if (!fs.existsSync(dir)) {
    return;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink() && !fs.existsSync(entryPath)) {
      fs.unlinkSync(entryPath);
    } else if (entry.isDirectory() && entry.name.startsWith('@')) {
      removeBrokenLinks(entryPath);
      removeEmptyScopeDir(entryPath);
    }
  }
}

function removeEmptyScopeDir(dir) {
  if (path.basename(dir).startsWith('@') && fs.existsSync(dir) && !fs.readdirSync(dir).length) {
    fs.rmdirSync(dir);
  }
}

function prune(dir, dryRun) {
  if (!fs.existsSync(path.join(dir, 'node_modules'))) {
    console.error(`[sentry] No node_modules directory found in ${dir}`);
    return 1;
  }

  const root = fs.realpathSync(dir);
  const nodeModules = path.join(root, 'node_modules') + path.sep;

  const all = collectReachablePackages(root, () => false);
  const kept = collectReachablePackages(
    root,
    (from, to) => to === BUILD_TOOLING_PACKAGE && !!from?.startsWith('@sentry/'),
  );
  const removed = [...all.keys()].filter(real => !kept.has(real) && real.startsWith(nodeModules));

  if (!removed.length) {
    console.log(
      `[sentry] Nothing to prune: ${BUILD_TOOLING_PACKAGE} is not installed, or a package outside of the Sentry SDK needs it.`,
    );
    return 0;
  }

  let size = 0;
  const names = new Map();
  const labels = [];
  const binDirs = new Set();

  for (const real of removed) {
    const manifest = readManifest(real);
    names.set(real, manifest.name);
    labels.push(`${manifest.name}@${manifest.version}`);
    const isNested = removed.some(other => real.startsWith(other + path.sep));
    if (!isNested) {
      size += directorySize(real);
    }
  }

  if (!dryRun) {
    for (const real of removed) {
      for (const link of all.get(real)) {
        if (link.startsWith(nodeModules)) {
          fs.rmSync(link, { recursive: true, force: true });
          removeEmptyScopeDir(path.dirname(link));
          binDirs.add(path.join(link.slice(0, link.lastIndexOf(`node_modules${path.sep}`)), 'node_modules', '.bin'));
        }
      }
      // pnpm keeps each package in `.pnpm/<id>/node_modules/<name>`, next to links to its dependencies.
      const pnpmDir = real.slice(0, -path.join('node_modules', names.get(real)).length - 1);
      const isPnpmPackage = path.basename(path.dirname(pnpmDir)) === '.pnpm';
      fs.rmSync(isPnpmPackage ? pnpmDir : real, { recursive: true, force: true });
    }
    binDirs.forEach(removeBrokenLinks);
    // pnpm also links each package into this directory, for packages that require undeclared dependencies.
    removeBrokenLinks(path.join(nodeModules, '.pnpm', 'node_modules'));
  }

  const megabytes = (size / 1024 / 1024).toFixed(1);
  console.log(
    `[sentry] ${dryRun ? 'Would remove' : 'Removed'} ${removed.length} packages from node_modules (${megabytes} MB):`,
  );
  for (const label of labels.sort()) {
    console.log(`  - ${label}`);
  }
  return 0;
}

let options;
try {
  options = parseArgs({
    options: {
      prune: { type: 'boolean' },
      dir: { type: 'string' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  }).values;
} catch (error) {
  console.error(`[sentry] ${error.message}\n\n${USAGE}`);
  process.exit(1);
}

if (options.help) {
  console.log(USAGE);
} else if (options.prune) {
  process.exitCode = prune(path.resolve(options.dir ?? '.'), !!options['dry-run']);
} else {
  console.error(USAGE);
  process.exitCode = 1;
}
