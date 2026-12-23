import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

export const NEXTJS_SIZES_FILE_PATH = path.resolve(import.meta.dirname, '../nextjs-sizes.json');
export const NEXTJS_SIZE_SCENARIOS = [
  { name: '@sentry/nextjs (Turbopack, errors only)', instrumentation: 'instrumentation-client.errors.js' },
  { name: '@sentry/nextjs (Turbopack, tracing)', instrumentation: 'instrumentation-client.js' },
  {
    name: '@sentry/nextjs (Turbopack, tracing excluded at build time)',
    instrumentation: 'instrumentation-client.errors.js',
    excludeTracing: true,
  },
];
export const NEXTJS_SIZE_CHECKS = NEXTJS_SIZE_SCENARIOS.flatMap(({ name }) => [
  { name, gzip: true },
  { name: `${name} - uncompressed`, gzip: false },
]);

export function measureNextjsOutput(directory, scenario = NEXTJS_SIZE_SCENARIOS[0]) {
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
    { name: scenario.name, size: gzip },
    { name: `${scenario.name} - uncompressed`, size: raw },
  ];
}
