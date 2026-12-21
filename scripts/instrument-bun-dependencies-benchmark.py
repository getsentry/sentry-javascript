from pathlib import Path
p = Path('dev-packages/node-integration-tests/utils/runner/installFixtureDependencies.ts')
s = "import { appendFileSync as appendBenchmarkProfile } from 'node:fs';\nimport { threadId } from 'worker_threads';\n" + p.read_text()
helper = r'''
function recordFixtureProfile(data: Record<string, unknown>): void {
  appendBenchmarkProfile(process.env.BUN_DEPENDENCY_PROFILE!, JSON.stringify({
    time: Date.now(),
    worker: threadId,
    pool: process.env.VITEST_POOL_ID,
    project: process.env.RUNTIME_BUILD_SCRIPT ? 'bundled' : process.env.RUNTIME_PRELOAD?.endsWith('bun-run.ts') ? 'runtime' : process.env.RUNTIME_PRELOAD ? 'sentry-bun' : 'node-suites',
    ...data,
  }) + '\n');
}

'''
s = s.replace('const dependencyInstalls = ', helper + 'const dependencyInstalls = ', 1)
s = s.replace('  const installPromise = getOrCreateDependencyInstall(key, dependencies, dependencySpecs);', '''  recordFixtureProfile({ kind: 'lookup', key, directory, hit: dependencyInstalls.has(key) });
  const waitStarted = performance.now();
  const installPromise = getOrCreateDependencyInstall(key, dependencies, dependencySpecs);''')
s = s.replace('  const sourceDirectory = await installPromise;', '''  const sourceDirectory = await installPromise;
  recordFixtureProfile({ kind: 'install-wait', key, directory, sourceDirectory, ms: performance.now() - waitStarted });''')
s = s.replace('async function copyDependencyInstall(source: string, destination: string): Promise<void> {', '''async function copyDependencyInstall(source: string, destination: string): Promise<void> {
  const started = performance.now();
  let success = false;
  try {
    await performDependencyCopy(source, destination);
    success = true;
  } finally {
    recordFixtureProfile({ kind: 'copy', source, destination, success, ms: performance.now() - started });
  }
}

async function performDependencyCopy(source: string, destination: string): Promise<void> {''')
s = s.replace('async function npmInstallWithRetry(cwd: string, deps: string[]): Promise<void> {', '''async function npmInstallWithRetry(cwd: string, deps: string[]): Promise<void> {
  const started = performance.now();
  let success = false;
  try {
    await performNpmInstallWithRetry(cwd, deps);
    success = true;
  } finally {
    recordFixtureProfile({ kind: 'npm-install', directory: cwd, dependencies: deps, success, ms: performance.now() - started });
  }
}

async function performNpmInstallWithRetry(cwd: string, deps: string[]): Promise<void> {''')
s = s.replace('      const sharedDirectory = await readSharedDependencyInstall(sharedIndex);', "      const sharedDirectory = await readSharedDependencyInstall(sharedIndex);\n      recordFixtureProfile({ kind: 'shared-lookup', key, hit: !!sharedDirectory, directory: sharedDirectory });")
p.write_text(s)
