import fs from 'node:fs';
import path from 'node:path';

/**
 * If a tarball is missing, npm silently installs the published package with the same version.
 */
export function assertLocalPackages(packages, localVersion) {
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
export function measurePackages(directory, locations) {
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
