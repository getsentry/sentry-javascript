import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NitroLike, SentryNitroOptions } from '../../src/nitro/module';
import { createSentryNitroModule } from '../../src/nitro/module';

type Decision = {
  enableHidden: boolean;
  deleteAfterUpload: boolean;
  log?: { level: 'info' | 'warn'; message: string };
};

const NO_CHANGE: Decision = { enableHidden: false, deleteAfterUpload: false };
const ENABLE_HIDDEN: Decision = {
  enableHidden: true,
  deleteAfterUpload: true,
  log: { level: 'info', message: 'Enabling hidden source maps.' },
};

let rootDir: string;
let serverDir: string;

function createNitro(options: Partial<NitroLike['options']> = {}) {
  const compiledHooks: Array<(nitro: unknown) => Promise<void>> = [];
  const nitro = {
    options: {
      rootDir,
      modules: [],
      plugins: [],
      scanDirs: [],
      virtual: {},
      sourcemap: false,
      experimental: {},
      output: { serverDir },
      ...options,
    },
    meta: { version: '3.0.261103-rc' },
    logger: { warn: vi.fn() },
    hooks: {
      hook: vi.fn((name: string, callback: (nitro: unknown) => Promise<void>) => {
        if (name === 'compiled') {
          compiledHooks.push(callback);
        }
      }),
    },
  } satisfies NitroLike;

  return {
    nitro,
    callCompiled: () => Promise.all(compiledHooks.map(hook => hook(nitro))),
    compiledHooks,
  };
}

function createManager(
  decision: Decision = ENABLE_HIDDEN,
  { uploaded = true, uploadPossible = true, release = { name: 'my-release', inject: true as boolean | 'html' } } = {},
) {
  return {
    normalizedOptions: { release },
    logger: { debug: vi.fn(), error: vi.fn() },
    telemetry: { emitBundlerPluginExecutionSignal: vi.fn(async () => undefined) },
    createRelease: vi.fn(async () => undefined),
    injectDebugIds: vi.fn(async () => undefined),
    uploadSourcemaps: vi.fn(async () => ({ uploaded })),
    deleteArtifacts: vi.fn(async () => undefined),
    sourceMaps: {
      uploadPossible,
      decide: vi.fn(() => decision),
      logDecision: vi.fn(),
      deleteFromOutput: vi.fn(async () => undefined),
    },
  };
}

function setup(nitro: NitroLike, manager: ReturnType<typeof createManager>, options: SentryNitroOptions = {}) {
  const createBuildPluginManager = vi.fn(() => manager);
  createSentryNitroModule(options, { createBuildPluginManager }).setup(nitro);
  return createBuildPluginManager;
}

// A config layer with the user's `sourcemap`, the way c12 hands it to Nitro.
function userLayer(sourcemap: unknown) {
  return { _c12: { layers: [{ config: { rootDir } }, { config: { sourcemap } }] } };
}

function writeOutputFile(relativePath: string): string {
  const file = join(serverDir, relativePath);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, '');
  return file;
}

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'sentry-nitro-sourcemaps-'));
  serverDir = join(rootDir, '.output/server');
  mkdirSync(serverDir, { recursive: true });
});

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true });
});

describe('Nitro module source maps', () => {
  it('passes the build options to the build plugin manager', () => {
    const { nitro } = createNitro();
    const errorHandler = () => undefined;

    const createBuildPluginManager = setup(nitro, createManager(), {
      org: 'my-org',
      project: 'my-project',
      authToken: 'token',
      sentryUrl: 'https://sentry.example.com',
      debug: true,
      errorHandler,
      release: { name: 'my-release' },
      sourcemaps: { ignore: ['**/ignored/**'] },
      serverConfigFile: false,
    });

    expect(createBuildPluginManager).toHaveBeenCalledWith(
      {
        org: 'my-org',
        project: 'my-project',
        authToken: 'token',
        url: 'https://sentry.example.com',
        headers: undefined,
        telemetry: undefined,
        silent: undefined,
        errorHandler,
        debug: true,
        release: { name: 'my-release' },
        sourcemaps: { ignore: ['**/ignored/**'], rewriteSources: expect.any(Function) },
        _metaOptions: { telemetry: { metaFramework: 'nitro' } },
      },
      { buildTool: 'nitro', loggerPrefix: '[sentry-nitro-module]' },
    );
  });

  it('names the sources relative to the app, unless `sourcemaps.rewriteSources` is set', () => {
    const { nitro } = createNitro();
    const rewriteSources = (source: string) => source;

    const createBuildPluginManager = setup(nitro, createManager());
    const userCreateBuildPluginManager = setup(createNitro().nitro, createManager(), {
      sourcemaps: { rewriteSources },
    });

    const [[defaultOptions]] = createBuildPluginManager.mock.calls as unknown as [[SentryNitroOptions]];
    expect(defaultOptions.sourcemaps?.rewriteSources?.('../../server/api/test.ts', {})).toBe('./server/api/test.ts');
    expect(userCreateBuildPluginManager).toHaveBeenCalledWith(
      expect.objectContaining({ sourcemaps: { rewriteSources } }),
      expect.anything(),
    );
  });

  it('turns on hidden source maps when `sourcemap` is unset, then uploads and removes them on `compiled`', async () => {
    const { nitro, callCompiled } = createNitro();
    const manager = createManager();
    const sourceMap = writeOutputFile('chunks/index.mjs.map');
    writeOutputFile('chunks/index.mjs');
    writeOutputFile('node_modules/dep/index.js.map');

    setup(nitro, manager);

    expect(manager.sourceMaps.decide).toHaveBeenCalledWith('unset', { log: false });
    expect(manager.sourceMaps.logDecision).toHaveBeenCalledWith(ENABLE_HIDDEN);
    expect(nitro.options.sourcemap).toBe('hidden');
    expect(nitro.options.experimental).toEqual({ sourcemapMinify: false });
    expect(manager.createRelease).not.toHaveBeenCalled();

    await callCompiled();

    expect(manager.telemetry.emitBundlerPluginExecutionSignal).toHaveBeenCalled();
    expect(manager.createRelease).toHaveBeenCalled();
    expect(manager.injectDebugIds).toHaveBeenCalledWith([serverDir]);
    expect(manager.uploadSourcemaps).toHaveBeenCalledWith([serverDir], { prepareArtifacts: false });
    expect(manager.sourceMaps.deleteFromOutput).toHaveBeenCalledWith([sourceMap]);
    expect(manager.deleteArtifacts).toHaveBeenCalled();
  });

  it('adds debug IDs to the copies that presets make of the server output, and removes their maps', async () => {
    // The layout of the `vercel` preset with `vercel.functionRules` and `baseURL: '/app/'`.
    const outputDir = join(rootDir, '.vercel/output');
    serverDir = join(outputDir, 'functions/__server.func');
    const { nitro, callCompiled } = createNitro({
      output: { dir: outputDir, serverDir, publicDir: join(outputDir, 'static/app') },
    });
    const manager = createManager();
    const sourceMap = writeOutputFile('index.mjs.map');
    const copiedSourceMap = join(outputDir, 'functions/api/foo.func/index.mjs.map');
    mkdirSync(join(copiedSourceMap, '..'), { recursive: true });
    writeFileSync(copiedSourceMap, '');
    mkdirSync(join(outputDir, 'static/app'), { recursive: true });
    writeFileSync(join(outputDir, 'static/app/client.js.map'), '');

    setup(nitro, manager);
    await callCompiled();

    expect(manager.injectDebugIds).toHaveBeenCalledWith([join(outputDir, 'functions')]);
    expect(manager.uploadSourcemaps).toHaveBeenCalledWith([serverDir], { prepareArtifacts: false });
    expect(manager.sourceMaps.deleteFromOutput).toHaveBeenCalledWith(
      expect.arrayContaining([sourceMap, copiedSourceMap]),
    );
    expect(manager.sourceMaps.deleteFromOutput).toHaveBeenCalledWith(
      expect.not.arrayContaining([join(outputDir, 'static/app/client.js.map')]),
    );
  });

  it('leaves the client maps alone when the server is inside the public assets', async () => {
    // The layout of the `cloudflare-pages` preset.
    const outputDir = join(rootDir, 'dist');
    serverDir = join(outputDir, '_worker.js');
    const { nitro, callCompiled } = createNitro({ output: { dir: outputDir, serverDir, publicDir: outputDir } });
    const manager = createManager();
    const sourceMap = writeOutputFile('index.js.map');
    mkdirSync(join(outputDir, '_nuxt'), { recursive: true });
    writeFileSync(join(outputDir, '_nuxt/client.js.map'), '');

    setup(nitro, manager);
    await callCompiled();

    expect(manager.injectDebugIds).toHaveBeenCalledWith([serverDir]);
    expect(manager.sourceMaps.deleteFromOutput).toHaveBeenCalledWith([sourceMap]);
  });

  it('keeps the maps it turned on when the upload fails', async () => {
    const { nitro, callCompiled } = createNitro();
    const manager = createManager(ENABLE_HIDDEN, { uploaded: false });
    writeOutputFile('index.mjs.map');

    setup(nitro, manager);
    await callCompiled();

    expect(manager.sourceMaps.deleteFromOutput).not.toHaveBeenCalled();
    expect(manager.logger.error).toHaveBeenCalledWith(
      'The source maps were not uploaded, so they stay in the build output.',
    );
  });

  it('removes the maps after a failed upload with `sourcemaps.delete: true`', async () => {
    const { nitro, callCompiled } = createNitro();
    const manager = createManager(ENABLE_HIDDEN, { uploaded: false });
    const sourceMap = writeOutputFile('index.mjs.map');

    setup(nitro, manager, { sourcemaps: { delete: true } });
    await callCompiled();

    expect(manager.sourceMaps.deleteFromOutput).toHaveBeenCalledWith([sourceMap]);
  });

  it('removes the maps when no upload can run and the decision says so', async () => {
    const { nitro, callCompiled } = createNitro({ sourcemap: true, ...userLayer(true) });
    const manager = createManager(
      { enableHidden: true, deleteAfterUpload: true },
      { uploaded: false, uploadPossible: false },
    );
    const sourceMap = writeOutputFile('index.mjs.map');

    setup(nitro, manager);
    await callCompiled();

    expect(manager.sourceMaps.deleteFromOutput).toHaveBeenCalledWith([sourceMap]);
  });

  it('does not count a `sourcemap` set by a preset as set by the user', () => {
    const { nitro } = createNitro({
      _c12: { layers: [{ config: { sourcemap: false, _meta: { name: 'some-preset' } } }] },
    });
    const manager = createManager();

    setup(nitro, manager);

    expect(manager.sourceMaps.decide).toHaveBeenCalledWith('unset', { log: false });
  });

  it.each([
    ['rollupConfig', true, 'visible'],
    ['rolldownConfig', 'hidden', 'hidden'],
    ['rolldownConfig', false, 'off'],
  ])('counts `%s.output.sourcemap: %j` from the user as the source map setting', (bundlerConfig, sourcemap, kind) => {
    const { nitro } = createNitro({
      _c12: { layers: [{ config: { rootDir, [bundlerConfig]: { output: { sourcemap } } } }] },
    });
    const manager = createManager(NO_CHANGE);

    setup(nitro, manager);

    expect(manager.sourceMaps.decide).toHaveBeenCalledWith(kind, { log: false });
  });

  it('leaves source maps off when the manager cannot upload them, and only creates the release', async () => {
    const { nitro, callCompiled } = createNitro();
    const manager = createManager(NO_CHANGE);

    setup(nitro, manager);
    await callCompiled();

    expect(nitro.options.sourcemap).toBe(false);
    expect(nitro.options.experimental).toEqual({});
    expect(manager.createRelease).toHaveBeenCalled();
    expect(manager.injectDebugIds).not.toHaveBeenCalled();
    expect(manager.uploadSourcemaps).not.toHaveBeenCalled();
  });

  it.each([
    [false, 'off'],
    ['inline', 'inline'],
  ])('keeps `sourcemap: %j` from the user, uploads nothing, and logs only at debug level', async (sourcemap, kind) => {
    const { nitro, callCompiled } = createNitro({ sourcemap, ...userLayer(sourcemap) });
    const manager = createManager({ ...NO_CHANGE, log: { level: 'warn', message: 'Source maps are off.' } });

    setup(nitro, manager);
    await callCompiled();

    expect(manager.sourceMaps.decide).toHaveBeenCalledWith(kind, { log: false });
    expect(manager.sourceMaps.logDecision).not.toHaveBeenCalled();
    expect(manager.logger.debug).toHaveBeenCalledWith('Source maps are off.');
    expect(nitro.options.sourcemap).toBe(sourcemap);
    expect(manager.createRelease).toHaveBeenCalled();
    expect(manager.uploadSourcemaps).not.toHaveBeenCalled();
  });

  it.each([
    [true, 'visible'],
    ['hidden', 'hidden'],
  ])('keeps `sourcemap: %j` from the user and uploads the maps without removing them', async (sourcemap, kind) => {
    const { nitro, callCompiled } = createNitro({ sourcemap, ...userLayer(sourcemap) });
    const manager = createManager(NO_CHANGE);

    setup(nitro, manager);
    await callCompiled();

    expect(manager.sourceMaps.decide).toHaveBeenCalledWith(kind, { log: false });
    expect(nitro.options.sourcemap).toBe(sourcemap);
    expect(nitro.options.experimental).toEqual({ sourcemapMinify: false });
    expect(manager.uploadSourcemaps).toHaveBeenCalledWith([serverDir], { prepareArtifacts: false });
    expect(manager.sourceMaps.deleteFromOutput).not.toHaveBeenCalled();
  });

  it('keeps the maps for a manual upload with `sourcemaps.upload: false`', async () => {
    const { nitro, callCompiled } = createNitro();
    const manager = createManager({ enableHidden: true, deleteAfterUpload: false });

    setup(nitro, manager, { sourcemaps: { upload: false, delete: false } });
    await callCompiled();

    expect(nitro.options.sourcemap).toBe('hidden');
    expect(manager.injectDebugIds).toHaveBeenCalledWith([serverDir]);
    expect(manager.uploadSourcemaps).not.toHaveBeenCalled();
    expect(manager.sourceMaps.deleteFromOutput).not.toHaveBeenCalled();
    expect(manager.deleteArtifacts).not.toHaveBeenCalled();
  });

  it.each([
    ['in development', { dev: true }, {}],
    ['for the prerenderer', { preset: 'nitro-prerender' }, {}],
    ['with `sourcemaps.disable: true`', {}, { sourcemaps: { disable: true } }],
  ])('does nothing %s', (_, nitroOptions: Partial<NitroLike['options']>, options: SentryNitroOptions) => {
    const { nitro, compiledHooks } = createNitro(nitroOptions);

    const createBuildPluginManager = setup(nitro, createManager(), options);

    expect(createBuildPluginManager).not.toHaveBeenCalled();
    expect(compiledHooks).toHaveLength(0);
    expect(nitro.options.sourcemap).toBe(false);
  });

  it('sets the release on the server before the server config runs, unless `release.inject` is false', async () => {
    const { nitro } = createNitro();
    setup(nitro, createManager());
    const virtual = nitro.options.virtual as Record<string, () => string>;

    expect(virtual['#sentry/nitro-plugin']!().split('\n')[0]).toBe('import "#sentry/nitro-release";');
    expect(virtual['#sentry/nitro-release']!()).toContain('globalThis.SENTRY_RELEASE = { id: "my-release" };');

    const { nitro: nitroWithoutInjection } = createNitro();
    setup(nitroWithoutInjection, createManager(ENABLE_HIDDEN, { release: { name: 'my-release', inject: false } }));

    expect(nitroWithoutInjection.options.virtual).not.toHaveProperty('#sentry/nitro-release');
  });

  it('does nothing without `createBuildPluginManager`', () => {
    const { nitro, compiledHooks } = createNitro();

    createSentryNitroModule({}).setup(nitro);

    expect(compiledHooks).toHaveLength(0);
    expect(nitro.options.sourcemap).toBe(false);
    expect(nitro.options.experimental).toEqual({});
  });
});
