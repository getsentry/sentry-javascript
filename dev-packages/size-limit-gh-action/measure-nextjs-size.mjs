import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPackedTarballs } from '../e2e-tests/lib/packedTarballUtils.mjs';
import { addPnpmOverrides } from '../e2e-tests/lib/pnpmOverrides.mjs';
import { syncPackedTarballSymlinks } from '../e2e-tests/lib/syncPackedTarballSymlinks.mjs';
import { measureNextjsOutput, NEXTJS_SIZE_SCENARIOS, NEXTJS_SIZES_FILE_PATH } from './utils/nextjs-size.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/nextjs');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-nextjs-size-'));
try {
  fs.cpSync(FIXTURE, directory, { recursive: true, filter: source => path.basename(source) !== 'node_modules' });
  const manifestPath = path.join(directory, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const repository = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  manifest.packageManager = repository.packageManager;

  const overrides = Object.fromEntries(
    getPackedTarballs().map(({ name, tarballPath }) => [name, `file:${tarballPath}`]),
  );
  const packages = JSON.parse(
    execFileSync('pnpm', ['--filter-prod', '@sentry/nextjs...', '-r', 'list', '--depth=-1', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
    }),
  );
  for (const { name } of packages) {
    if (!overrides[name]) {
      throw new Error(`Missing local tarball for ${name}.`);
    }
  }

  manifest.dependencies['@sentry/nextjs'] = overrides['@sentry/nextjs'];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  syncPackedTarballSymlinks();
  await addPnpmOverrides(directory, path.join(ROOT, 'dev-packages/e2e-tests/packed'));

  execFileSync('pnpm', ['install', '--no-frozen-lockfile', '--ignore-scripts'], { cwd: directory, stdio: 'inherit' });
  const next = path.join(directory, 'node_modules/next/dist/bin/next');
  const results = [];
  for (const scenario of NEXTJS_SIZE_SCENARIOS) {
    process.stdout.write(`Measuring ${scenario.name}\n`);
    fs.copyFileSync(path.join(FIXTURE, scenario.instrumentation), path.join(directory, 'instrumentation-client.js'));
    fs.rmSync(path.join(directory, '.next'), { recursive: true, force: true });
    execFileSync(process.execPath, [next, 'build', '--experimental-build-mode=compile'], {
      cwd: directory,
      stdio: 'inherit',
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: '1',
        SENTRY_RELEASE: 'sentry-size-fixture',
        SENTRY_AGENT_HINTS: '0',
        SENTRY_SIZE_EXCLUDE_TRACING: scenario.excludeTracing ? '1' : '0',
      },
    });
    results.push(...measureNextjsOutput(path.join(directory, '.next'), scenario));
  }
  fs.writeFileSync(NEXTJS_SIZES_FILE_PATH, JSON.stringify(results, null, 2));
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
