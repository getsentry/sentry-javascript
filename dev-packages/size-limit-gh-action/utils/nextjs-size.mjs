import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

export const NEXTJS_SIZES_FILE_PATH = path.resolve(import.meta.dirname, '../nextjs-sizes.json');
export const NEXTJS_SIZE_CHECKS = [
  { name: '@sentry/nextjs (Turbopack initial client JS)', gzip: true },
  { name: '@sentry/nextjs (Turbopack initial client JS) - uncompressed', gzip: false },
];

export function measureNextjsOutput(directory) {
  const { rootMainFiles } = JSON.parse(fs.readFileSync(path.join(directory, 'build-manifest.json'), 'utf8'));
  if (!Array.isArray(rootMainFiles) || rootMainFiles.length === 0) {
    throw new Error('Next.js build manifest has no initial client files.');
  }

  const files = [...new Set(rootMainFiles)].filter(file => file.endsWith('.js'));
  const chunks = files.map(file => {
    if (path.isAbsolute(file) || path.relative(directory, path.resolve(directory, file)).startsWith('..')) {
      throw new Error(`Unexpected initial client path: ${file}`);
    }
    return fs.readFileSync(path.join(directory, file));
  });
  if (!chunks.some(chunk => chunk.includes('sentry.javascript.'))) {
    throw new Error('Sentry is missing from the measured initial client JavaScript.');
  }

  const gzip = chunks.reduce((total, chunk) => total + gzipSync(chunk, { level: 9 }).length, 0);
  const raw = chunks.reduce((total, chunk) => total + chunk.length, 0);
  return [
    { name: NEXTJS_SIZE_CHECKS[0].name, size: gzip },
    { name: NEXTJS_SIZE_CHECKS[1].name, size: raw },
  ];
}
