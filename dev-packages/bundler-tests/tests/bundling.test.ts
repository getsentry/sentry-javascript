import { describe, expect, beforeAll, test } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';

import * as esbuild from 'esbuild';
import webpack from 'webpack';
import { rollup } from 'rollup';
import { build as viteBuild } from 'vite';
import nodeResolve from '@rollup/plugin-node-resolve';

// Helper functions
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function distDir(name: string): string {
  const dir = path.join(__dirname, '..', 'dist', name);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function rimraf(dir: string): void {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readAllJs(outDir: string): string {
  let contents = '';
  const stack = [outDir];
  while (stack.length) {
    const current = stack.pop()!;
    for (const entry of fs.readdirSync(current)) {
      const full = path.join(current, entry);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) {
        stack.push(full);
      } else if (entry.endsWith('.js') || entry.endsWith('.mjs')) {
        contents += fs.readFileSync(full, 'utf8');
      }
    }
  }
  return contents;
}

function fixtureEntry(name: string): string {
  return path.resolve(__dirname, '..', 'fixtures', name, 'index.js');
}

function rootDir(): string {
  return path.join(__dirname, '../../..');
}

const SPOTLIGHT_URL = 'localhost:8969';

type BundleMode = 'development' | 'production';

function runWebpack(outDir: string, config: webpack.Configuration): Promise<string> {
  return new Promise((resolve, reject) => {
    const compiler = webpack(config);
    compiler?.run((err: Error | null | undefined, stats: webpack.Stats | undefined) => {
      try {
        if (err) throw err;
        if (stats?.hasErrors()) {
          throw new Error(stats.toString('errors-only'));
        }
        resolve(readAllJs(outDir));
      } catch (e) {
        reject(e);
      } finally {
        compiler.close(() => {});
      }
    });
  });
}

function bundleWithWebpack(mode: BundleMode): Promise<string> {
  const outDir = distDir(`webpack-${mode}`);
  rimraf(outDir);
  return runWebpack(outDir, {
    mode,
    entry: fixtureEntry('basic'),
    output: { path: outDir, filename: 'bundle.js' },
  });
}

async function bundleWithRollup(mode: BundleMode): Promise<string> {
  const outDir = distDir(`rollup-${mode}`);
  rimraf(outDir);

  const bundle = await rollup({
    input: fixtureEntry('basic'),
    plugins: [
      nodeResolve({
        // There should really be a default where these get specified automatically
        exportConditions: [mode === 'production' ? 'production' : 'development'],
      }),
    ],
  });
  await bundle.write({ dir: outDir, format: 'esm' });
  await bundle.close();
  return readAllJs(outDir);
}

async function bundleWithVite(mode: BundleMode): Promise<string> {
  const outDir = distDir(`vite-${mode}`);
  rimraf(outDir);

  // In Vitest, NODE_ENV is always 'test', so we need to override it here
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = mode;

  await viteBuild({
    mode,
    root: path.dirname(fixtureEntry('basic')),
    build: { outDir, minify: mode === 'production' },
  });

  process.env.NODE_ENV = prev;

  return readAllJs(outDir);
}

describe('spotlight', () => {
  beforeAll(() => {
    const distRoot = path.join(rootDir(), 'dist');
    rimraf(distRoot);
  });

  const cases: [string, (mode: BundleMode) => Promise<string>][] = [
    ['webpack', bundleWithWebpack],
    ['rollup', bundleWithRollup],
    ['vite', bundleWithVite],
  ];

  for (const [name, bundler] of cases) {
    test(`${name} development bundle contains spotlight`, async () => {
      const code = await bundler('development');
      expect(code).toContain(SPOTLIGHT_URL);
    });

    test(`${name} production bundle does not contain spotlight`, async () => {
      const code = await bundler('production');
      expect(code).not.toContain(SPOTLIGHT_URL);
    });
  }
});

function bundleEntryWithWebpack(
  name: string,
  entrySource: string,
  configure: (outDir: string) => webpack.Configuration,
): Promise<string> {
  const outDir = distDir(name);
  rimraf(outDir);
  const entryFile = path.join(outDir, 'entry.mjs');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(entryFile, entrySource);

  const config = configure(outDir);
  return runWebpack(outDir, {
    mode: 'production',
    entry: entryFile,
    ...config,
    output: { path: outDir, filename: 'bundle.js', ...config.output },
  });
}

describe('esm tree-shaking', () => {
  test('edge bundle using @sentry/vercel-edge drops unused node: imports', async () => {
    const code = await bundleEntryWithWebpack(
      'webpack-edge-treeshake',
      `import { init, captureException } from '@sentry/vercel-edge';\ninit();\ncaptureException(new Error('edge'));\n`,
      () => ({
        target: 'webworker',
        externals: {
          'node:async_hooks': 'module node:async_hooks',
        },
        experiments: {
          outputModule: true,
        },
        output: {
          module: true,
          library: { type: 'module' },
        },
        resolve: {
          conditionNames: ['edge-light', 'worker', 'import'],
        },
        optimization: {
          minimize: false,
        },
      }),
    );

    expect(code).not.toMatch(/["']node:(fs|module|path|os|child_process|worker_threads|http|https|net|tls)["']/);
  });

  test('@sentry/node default ESM export tree-shakes unused integrations and runtime injection', async () => {
    const code = await bundleEntryWithWebpack(
      'webpack-node-treeshake',
      `import { getDefaultIntegrationsWithoutPerformance, initWithoutDefaultIntegrations, captureException } from '@sentry/node';\ninitWithoutDefaultIntegrations({ defaultIntegrations: getDefaultIntegrationsWithoutPerformance() });\ncaptureException(new Error('node'));\n`,
      () => ({
        target: 'node',
        plugins: [
          new webpack.DefinePlugin({
            __SENTRY_CHANNEL_INJECTION__: false,
            __SENTRY_TRACING__: false,
          }),
        ],
        optimization: {
          minimize: true,
        },
      }),
    );

    expect(code).not.toContain('Anthropic_AI');
    expect(code).not.toContain('Registered diagnostics-channel injection');
    expect(code).not.toContain('TRACING_DUMP');
  });
});

// esbuild drops unused code from one file only when each module-scope statement is free of side
// effects, or annotated as such. It does not look into the functions that are called.
//
// For Node, esbuild sets the `node` condition, so it resolves the flat ESM build like Node does. A
// neutral build with only `module` resolves the per-module build, as a browser bundler does.
async function bundleWithEsbuild(entrySource: string, build: 'flat' | 'per-module'): Promise<string> {
  const target: esbuild.BuildOptions =
    build === 'flat'
      ? { platform: 'node' }
      : {
          platform: 'neutral',
          conditions: ['module'],
          mainFields: ['module', 'main'],
          external: [...builtinModules, ...builtinModules.map(m => `node:${m}`)],
        };
  const result = await esbuild.build({
    stdin: { contents: entrySource, resolveDir: path.join(__dirname, '..'), loader: 'js' },
    bundle: true,
    write: false,
    format: 'esm',
    minify: true,
    logLevel: 'silent',
    ...target,
  });
  return result.outputFiles[0]!.text;
}

describe('flat esm tree-shaking', () => {
  test('esbuild drops unused integrations from the flat build', async () => {
    const code = await bundleWithEsbuild(
      `import { captureException } from '@sentry/node';\ncaptureException(new Error('node'));\n`,
      'flat',
    );

    expect(code).not.toContain('Anthropic_AI');
    expect(code).not.toContain('PRISMA');
  });

  test('esbuild bundles init() from the flat build about as small as from the per-module build', async () => {
    const bundleInit = (build: 'flat' | 'per-module'): Promise<string> =>
      bundleWithEsbuild(
        `import { init } from '@sentry/node';\ninit({ dsn: 'https://public@dsn.ingest.sentry.io/1' });\n`,
        build,
      );
    const [flat, modular] = await Promise.all([bundleInit('flat'), bundleInit('per-module')]);

    expect(flat.length).toBeLessThan(modular.length * 1.05);
  });
});

/** The SDK build folders (`esm`, `esm-flat`, `cjs`) that a bundle's modules come from. */
function sdkBuilds(files: string[]): string[] {
  const builds = new Set<string>();
  for (const file of files) {
    const build = file.replace(/\\/g, '/').match(/\/packages\/[^/]+\/build\/([^/]+)\//)?.[1];
    if (build) {
      builds.add(build);
    }
  }
  return [...builds].sort();
}

const NODE_ENTRY = `import { init } from '@sentry/node';\ninit({ dsn: 'https://public@dsn.ingest.sentry.io/1' });\n`;

async function esbuildInputs(contents: string, options: esbuild.BuildOptions): Promise<string[]> {
  const result = await esbuild.build({
    stdin: { contents, resolveDir: path.join(__dirname, '..'), loader: 'js' },
    bundle: true,
    write: false,
    format: 'esm',
    metafile: true,
    logLevel: 'silent',
    ...options,
  });
  return Object.keys(result.metafile!.inputs);
}

async function rollupFiles(name: string, exportConditions?: string[]): Promise<string[]> {
  const entry = path.join(distDir(name), 'entry.mjs');
  fs.writeFileSync(entry, NODE_ENTRY);
  const bundle = await rollup({
    input: entry,
    external: id => id.startsWith('node:'),
    plugins: [nodeResolve({ preferBuiltins: true, exportConditions })],
    onwarn: () => {},
  });
  const files = bundle.cache!.modules.map(module => module.id);
  await bundle.close();
  return files;
}

// The `exports` maps send Node, and every tool that resolves for Node, to the flat ESM build.
// Browser bundlers and edge runtimes get the per-module build, which they tree-shake best. Each
// graph must use one build only: a package that appears in both runs its module-scope code twice,
// with separate state. A tool that resolves for Node must also agree with Node, because it may
// leave an import for Node to resolve at runtime and copy only the files it resolved.
describe('build resolution', () => {
  test('esbuild for Node resolves the flat build', async () => {
    expect(sdkBuilds(await esbuildInputs(NODE_ENTRY, { platform: 'node' }))).toEqual(['esm-flat']);
  });

  // Nitro 2 resolves with rollup and `node`, then lets Node resolve the bare import at runtime.
  test('rollup with the `node` condition resolves the flat build', async () => {
    expect(sdkBuilds(await rollupFiles('rollup-resolution-node', ['node']))).toEqual(['esm-flat']);
  });

  test('webpack for Node resolves the flat build', async () => {
    const outDir = distDir('webpack-resolution');
    const entry = path.join(outDir, 'entry.mjs');
    fs.writeFileSync(entry, NODE_ENTRY);
    const stats = await new Promise<webpack.Stats>((resolve, reject) => {
      webpack(
        { mode: 'none', entry, target: 'node', externalsPresets: { node: true }, output: { path: outDir } },
        (err, result) => (err || !result ? reject(err) : resolve(result)),
      );
    });
    const files = (stats.toJson({ modules: true }).modules ?? []).map(module => module.nameForCondition ?? '');
    expect(sdkBuilds(files)).toEqual(['esm-flat']);
  });

  test('vite resolves the flat build for an SSR bundle', async () => {
    const outDir = distDir('vite-resolution');
    const entry = path.join(outDir, 'entry.mjs');
    fs.writeFileSync(entry, NODE_ENTRY);
    const result = await viteBuild({
      configFile: false,
      logLevel: 'silent',
      root: outDir,
      build: { ssr: entry, write: false },
      ssr: { noExternal: true },
    });
    const output = (Array.isArray(result) ? result[0] : result) as { output: { modules?: Record<string, unknown> }[] };
    expect(sdkBuilds(Object.keys(output.output[0]!.modules ?? {}))).toEqual(['esm-flat']);
  });

  test('rollup without the `node` condition resolves the per-module build', async () => {
    expect(sdkBuilds(await rollupFiles('rollup-resolution'))).toEqual(['esm']);
  });

  test('esbuild for the browser resolves the per-module build of @sentry/core', async () => {
    const entry = `import { init } from '@sentry/browser';\ninit({});\n`;
    const inputs = (await esbuildInputs(entry, { platform: 'browser' })).filter(file =>
      file.includes('/packages/core/'),
    );
    expect(inputs.length).toBeGreaterThan(0);
    expect(sdkBuilds(inputs)).toEqual(['esm']);
  });

  test('esbuild with wrangler conditions resolves the per-module build for @sentry/cloudflare', async () => {
    const entry = `import { withSentry } from '@sentry/cloudflare';\nexport default withSentry(() => ({}), { fetch: () => new Response('') });\n`;
    const inputs = await esbuildInputs(entry, {
      platform: 'browser',
      conditions: ['workerd', 'worker', 'browser'],
      external: ['node:*'],
    });
    expect(sdkBuilds(inputs)).toEqual(['esm']);
  });

  test('esbuild with edge-light conditions resolves the per-module build for @sentry/vercel-edge', async () => {
    const entry = `import { init } from '@sentry/vercel-edge';\ninit();\n`;
    const inputs = await esbuildInputs(entry, {
      platform: 'browser',
      conditions: ['edge-light', 'worker'],
      external: ['node:*'],
    });
    expect(sdkBuilds(inputs)).toEqual(['esm']);
  });
});
