import type * as SentryCore from '@sentry/core';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type * as NodeModule from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type LoadResult = { format?: string | null; source?: string };
type LoadHook = (url: string, context: unknown, nextLoad: (url: string, context: unknown) => LoadResult) => unknown;

// The registration installs real Node module hooks, which we neither want nor need here. Stub the
// tracing-hooks surface so the tests can drive the diagnostics callback directly, and neuter
// `node:module`'s hook installers: on Node 24.13+/26 the stable-sync-hooks path would otherwise call
// the real `Module.registerHooks({ resolve, load })` with the mocked (undefined-returning) callbacks,
// leaving a broken resolve hook installed process-wide that crashes vitest's next dynamic `import()`.
const registerHooksMock = vi.fn<(options: { load: LoadHook; resolve: unknown }) => void>();
const modulePrototypeMock = vi.hoisted(() => ({ _compile: vi.fn() }));
vi.mock('node:module', async importOriginal => {
  const actual = await importOriginal<typeof NodeModule>();
  return {
    ...actual,
    Module: { prototype: modulePrototypeMock },
    registerHooks: (options: { load: LoadHook; resolve: unknown }) => registerHooksMock(options),
    register: vi.fn(),
  };
});

const setDiagnosticsHookMock = vi.fn<(cb: DiagnosticsCallback) => void>();
vi.mock('@apm-js-collab/tracing-hooks/lib/diagnostics.js', () => ({
  setDiagnosticsHook: (cb: DiagnosticsCallback) => setDiagnosticsHookMock(cb),
  emitDiagnostics: (event: Parameters<DiagnosticsCallback>[0]) => setDiagnosticsHookMock.mock.lastCall?.[0](event),
}));
vi.mock('@apm-js-collab/tracing-hooks', () => ({
  default: class {
    patch(): void {}
  },
}));
const loadMock = vi.fn<LoadHook>();
vi.mock('@apm-js-collab/tracing-hooks/hook-sync.mjs', () => ({
  initialize: vi.fn(),
  load: (...args: Parameters<LoadHook>) => loadMock(...args),
  resolve: vi.fn(),
  createDiagnosticsPort: vi.fn(),
}));

// Neutralise `consoleSandbox` (it swaps in the pristine console during its callback, which would
// bypass a spy) so we can assert the always-on warning directly.
vi.mock('@sentry/core', async importOriginal => {
  const actual = await importOriginal<typeof SentryCore>();
  return { ...actual, consoleSandbox: (cb: () => unknown) => cb() };
});

import { GLOBAL_OBJ } from '@sentry/core';
import type * as BunModule from '../src/bun';
import type * as RegisterModule from '../src/register';

type DiagnosticsCallback = (event: { moduleName: string; error?: unknown }) => void;

describe('registerDiagnosticsChannelInjection - bundled/tree-shaken detection', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  // Re-imported per test (see `beforeEach`) so the one-warning-per-process module state is fresh.
  let registerDiagnosticsChannelInjection: typeof RegisterModule.registerDiagnosticsChannelInjection;

  /**
   * The bundling warnings only. Registration itself can warn for unrelated reasons in this
   * environment (Node's module-hook APIs are not stubbed), which is not what these tests assert on.
   */
  function bundlingWarnings(): string[] {
    return warnSpy.mock.calls.map(([message]) => String(message)).filter(m => m.includes('was bundled into'));
  }

  /** The isolated per-module failure warnings only (a transform failure that is not a stripped transformer). */
  function moduleFailureWarnings(): string[] {
    return warnSpy.mock.calls.map(([message]) => String(message)).filter(m => m.includes('Could not instrument'));
  }

  /** The callback the registration handed to tracing-hooks. */
  function diagnosticsCallback(): DiagnosticsCallback {
    const [callback] = setDiagnosticsHookMock.mock.lastCall ?? [];
    if (!callback) {
      throw new Error('registerDiagnosticsChannelInjection() did not install a diagnostics hook');
    }
    return callback;
  }

  beforeEach(async () => {
    modulePrototypeMock._compile = vi.fn();
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
    setDiagnosticsHookMock.mockClear();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // The one-warning-per-process flags are module state, so each test needs a fresh module — hence
    // the dynamic re-import below rather than a static top-level one (`resetModules` cannot refresh
    // an already-bound static import).
    vi.resetModules();
    ({ registerDiagnosticsChannelInjection } = await import('../src/register'));
  });

  afterEach(() => {
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
    vi.unstubAllGlobals();
    warnSpy.mockRestore();
  });

  it('installs the CommonJS compiler fallback on Deno', () => {
    vi.stubGlobal('Deno', { version: { deno: '2.8.3' } });
    const originalCompile = modulePrototypeMock._compile;

    registerDiagnosticsChannelInjection();

    expect(modulePrototypeMock._compile).not.toBe(originalCompile);
  });

  it('includes the underlying error when registering the hooks fails', () => {
    // Deno always takes the `Module.registerHooks` path, independent of the Node version running the tests.
    (globalThis as { Deno?: unknown }).Deno = { version: { deno: '2.8.3' } };
    registerHooksMock.mockImplementationOnce(() => {
      throw new Error('boom');
    });

    try {
      registerDiagnosticsChannelInjection();
    } finally {
      delete (globalThis as { Deno?: unknown }).Deno;
    }

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to register diagnostics-channel injection hooks (boom)'),
    );
    expect(GLOBAL_OBJ.__SENTRY_ORCHESTRION__?.runtimeUnavailable).toBe(true);
  });

  it('says the deployment is missing a file when registering fails with ERR_MODULE_NOT_FOUND', () => {
    (globalThis as { Deno?: unknown }).Deno = { version: { deno: '2.8.3' } };
    registerHooksMock.mockImplementationOnce(() => {
      throw Object.assign(new Error("Cannot find module '/var/task/hook.js'"), { code: 'ERR_MODULE_NOT_FOUND' });
    });

    try {
      registerDiagnosticsChannelInjection();
    } finally {
      delete (globalThis as { Deno?: unknown }).Deno;
    }

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "your deployment is missing a file from `@sentry/server-runtime-injection` (Cannot find module '/var/task/hook.js')",
      ),
    );
    expect(GLOBAL_OBJ.__SENTRY_ORCHESTRION__?.runtimeUnavailable).toBe(true);
  });

  it('warns once when a module fails to transform because the transformer was tree-shaken', () => {
    registerDiagnosticsChannelInjection();
    const onDiagnostics = diagnosticsCallback();

    // A tree-shaken chain: the vendored `parse`/`generate` are `undefined`, so the transform throws
    // a TypeError. The bundler that stripped them also renames these module-level imports while
    // merging modules — esbuild emits `parse3` — so the fingerprint must not hinge on the name.
    onDiagnostics({ moduleName: 'mysql2', error: new TypeError('parse3 is not a function') });
    onDiagnostics({ moduleName: 'pg', error: new TypeError('parse3 is not a function') });

    expect(bundlingWarnings()).toHaveLength(1);
    expect(bundlingWarnings()[0]).toContain('mysql2');
    expect(bundlingWarnings()[0]).toContain('docs.sentry.io');
    // The underlying error is surfaced so the warning is self-diagnosing.
    expect(bundlingWarnings()[0]).toContain('parse3 is not a function');
  });

  it.each([
    // Rollup/Vite deconflict merged bindings with a `$N` suffix, not a bare number.
    ['rollup/vite `$N` suffix', 'generate$1 is not a function'],
    // Production minifiers rename the stripped import to a short opaque identifier.
    ['minified short name', 'e is not a function'],
  ])('detects a tree-shaken transformer whose primitive was renamed (%s)', (_label, reason) => {
    registerDiagnosticsChannelInjection();

    diagnosticsCallback()({ moduleName: 'mysql2', error: new TypeError(reason) });

    expect(bundlingWarnings()).toHaveLength(1);
    expect(bundlingWarnings()[0]).toContain('mysql2');
    expect(bundlingWarnings()[0]).toContain(reason);
  });

  it('treats a member-expression TypeError as an isolated failure, not bundling', () => {
    registerDiagnosticsChannelInjection();

    // `x.y is not a function` is an ordinary per-module bug, not a stripped bare top-level binding,
    // so even as the first failing module it must not be blamed on bundling.
    diagnosticsCallback()({ moduleName: 'lib-member', error: new TypeError('node.foo is not a function') });

    expect(bundlingWarnings()).toEqual([]);
    expect(moduleFailureWarnings()).toHaveLength(1);
    expect(moduleFailureWarnings()[0]).toContain('lib-member');
  });

  it('reports a non-stripped transform TypeError as an isolated failure, not bundling', () => {
    registerDiagnosticsChannelInjection();

    // `transform is not a function` (a config operator not registered at runtime) is not the
    // stripped-parser fingerprint, so even as the first and only failing module it must not be
    // blamed on bundling.
    diagnosticsCallback()({ moduleName: 'lib-op-missing', error: new TypeError('transform is not a function') });

    expect(bundlingWarnings()).toEqual([]);
    expect(moduleFailureWarnings()).toHaveLength(1);
    expect(moduleFailureWarnings()[0]).toContain('lib-op-missing');
    expect(moduleFailureWarnings()[0]).toContain('transform is not a function');
  });

  it('treats a stripped-parser error as isolated once another module has been instrumented', () => {
    registerDiagnosticsChannelInjection();
    const onDiagnostics = diagnosticsCallback();

    // A successful transform proves the transformer works, so a later `parse is not a function`
    // cannot be a tree-shaken transformer — it is isolated to that module.
    onDiagnostics({ moduleName: 'lib-ok' });
    onDiagnostics({ moduleName: 'lib-guarded', error: new TypeError('parse is not a function') });

    expect(bundlingWarnings()).toEqual([]);
    expect(moduleFailureWarnings()).toHaveLength(1);
    expect(moduleFailureWarnings()[0]).toContain('lib-guarded');
  });

  it('warns once per module for isolated failures', () => {
    registerDiagnosticsChannelInjection();
    const onDiagnostics = diagnosticsCallback();

    onDiagnostics({ moduleName: 'lib-dup', error: new TypeError('transform is not a function') });
    onDiagnostics({ moduleName: 'lib-dup', error: new TypeError('transform is not a function') });
    onDiagnostics({ moduleName: 'lib-other', error: new TypeError('transform is not a function') });

    expect(moduleFailureWarnings()).toHaveLength(2);
  });

  it('stays quiet for transform failures that are not a stripped transformer', () => {
    registerDiagnosticsChannelInjection();

    diagnosticsCallback()({ moduleName: 'mysql2', error: new Error('Failed to find injection points') });

    expect(bundlingWarnings()).toEqual([]);
  });

  it('does not warn when modules transform successfully', () => {
    registerDiagnosticsChannelInjection();
    const onDiagnostics = diagnosticsCallback();

    onDiagnostics({ moduleName: 'mysql2' });

    expect(bundlingWarnings()).toEqual([]);
    // The module is recorded so channel integrations know to subscribe.
    expect(GLOBAL_OBJ.__SENTRY_ORCHESTRION__?.runtime).toEqual(['mysql2']);
  });

  it('installs hooks only once', () => {
    registerDiagnosticsChannelInjection();
    registerDiagnosticsChannelInjection();

    expect(setDiagnosticsHookMock).toHaveBeenCalledTimes(1);
  });
});

describe('registerDiagnosticsChannelInjection - Deno module formats', () => {
  let fixtureDir: string;
  let registerDiagnosticsChannelInjection: typeof RegisterModule.registerDiagnosticsChannelInjection;
  let loadHook: LoadHook;

  beforeAll(() => {
    fixtureDir = mkdtempSync(join(tmpdir(), 'sentry-deno-formats-'));
    mkdirSync(join(fixtureDir, 'esm-package', 'lib'), { recursive: true });
    writeFileSync(join(fixtureDir, 'esm-package', 'package.json'), JSON.stringify({ type: 'module' }));
    writeFileSync(join(fixtureDir, 'esm-package', 'lib', 'index.js'), 'export default 1;');
    mkdirSync(join(fixtureDir, 'cjs-package'), { recursive: true });
    writeFileSync(join(fixtureDir, 'cjs-package', 'package.json'), JSON.stringify({}));
    writeFileSync(join(fixtureDir, 'cjs-package', 'index.js'), 'module.exports = 1;');
  });

  afterAll(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
    (globalThis as { Deno?: unknown }).Deno = { version: { deno: '2.8.3' } };
    vi.resetModules();
    registerHooksMock.mockClear();
    // The transform reads the format from what `nextLoad` returns, so the stub forwards to it.
    loadMock.mockImplementation((url, context, nextLoad) => nextLoad(url, context));

    ({ registerDiagnosticsChannelInjection } = await import('../src/register'));
    registerDiagnosticsChannelInjection();

    const [options] = registerHooksMock.mock.lastCall ?? [];
    if (!options) {
      throw new Error('registerDiagnosticsChannelInjection() did not call Module.registerHooks()');
    }
    loadHook = options.load;
  });

  afterEach(() => {
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
    delete (globalThis as { Deno?: unknown }).Deno;
    loadMock.mockReset();
  });

  it.each([
    ['a `.js` file in a `"type": "module"` package', 'esm-package/lib/index.js', 'module'],
    ['an `.mjs` file', 'cjs-package/other.mjs', 'module'],
    ['a `.json` file', 'cjs-package/package.json', 'json'],
  ])('restores the format Deno leaves out for %s', (_label, file, format) => {
    const url = pathToFileURL(join(fixtureDir, file)).href;

    expect(loadHook(url, {}, () => ({ format: null }))).toEqual({ format });
  });

  it('keeps the format missing for a `.js` file in a package without `"type": "module"`', () => {
    const url = pathToFileURL(join(fixtureDir, 'cjs-package', 'index.js')).href;

    expect(loadHook(url, {}, () => ({ format: null }))).toEqual({ format: null });
  });

  it.each([
    ['a `.js` file in a `"type": "module"` package', 'esm-package/lib/index.js'],
    ['an `.mjs` file', 'cjs-package/other.mjs'],
  ])('gives no source for `require()` of %s', (_label, file) => {
    const url = pathToFileURL(join(fixtureDir, file)).href;
    const nextLoad = (): { source: string } => ({ source: 'export default 1;' });

    expect(loadHook(url, { conditions: ['node', 'require'] }, nextLoad)).toEqual({
      format: 'module',
      source: undefined,
    });
    expect(loadHook(url, { conditions: ['node', 'import'] }, nextLoad)).toEqual({
      format: 'module',
      source: 'export default 1;',
    });
  });

  it('keeps the source for `require()` of a CommonJS file', () => {
    const url = pathToFileURL(join(fixtureDir, 'cjs-package', 'index.js')).href;
    const nextLoad = (): { source: string } => ({ source: 'module.exports = 1;' });

    expect(loadHook(url, { conditions: ['node', 'require'] }, nextLoad)).toEqual({ source: 'module.exports = 1;' });
  });

  it('keeps a format that Deno reports', () => {
    const url = pathToFileURL(join(fixtureDir, 'esm-package', 'lib', 'index.js')).href;

    expect(loadHook(url, {}, () => ({ format: 'commonjs' }))).toEqual({ format: 'commonjs' });
  });
});

describe('registerBunRuntimeInjection', () => {
  type OnLoad = (args: { path: string }) => { contents: string; loader: string } | undefined;

  let fixtureDir: string;
  let registerBunRuntimeInjection: typeof BunModule.registerBunRuntimeInjection;
  let pluginMock: ReturnType<typeof vi.fn>;

  /** The `onLoad` callback of the plugin that the registration handed to `Bun.plugin()`. */
  function onLoadCallback(): OnLoad {
    const onLoad = vi.fn();
    const [plugin] = pluginMock.mock.lastCall ?? [];
    plugin.setup({ onLoad });
    return onLoad.mock.lastCall?.[1];
  }

  beforeAll(() => {
    fixtureDir = mkdtempSync(join(tmpdir(), 'sentry-bun-plugin-'));
    mkdirSync(join(fixtureDir, 'node_modules', 'mysql', 'lib'), { recursive: true });
    writeFileSync(join(fixtureDir, 'node_modules', 'mysql', 'package.json'), JSON.stringify({ version: '2.18.1' }));
    writeFileSync(
      join(fixtureDir, 'node_modules', 'mysql', 'lib', 'Connection.js'),
      'function Connection() {}\nConnection.prototype.query = function query(sql) { return sql; };\nmodule.exports = Connection;\n',
    );
    writeFileSync(join(fixtureDir, 'node_modules', 'mysql', 'index.js'), 'module.exports = {};');
  });

  afterAll(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
    setDiagnosticsHookMock.mockClear();
    registerHooksMock.mockClear();
    pluginMock = vi.fn();
    vi.resetModules();
    ({ registerBunRuntimeInjection } = await import('../src/bun'));
  });

  afterEach(() => {
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
    vi.unstubAllGlobals();
  });

  it('transforms instrumented modules with `Bun.plugin()` and records them', () => {
    vi.stubGlobal('Bun', { version: '1.5.0', plugin: pluginMock });

    registerBunRuntimeInjection();
    registerBunRuntimeInjection();

    expect(pluginMock).toHaveBeenCalledTimes(1);
    expect(registerHooksMock).not.toHaveBeenCalled();

    const result = onLoadCallback()({ path: join(fixtureDir, 'node_modules', 'mysql', 'lib', 'Connection.js') });

    expect(result).toEqual({ contents: expect.stringContaining('orchestrion:mysql:query'), loader: 'js' });
    expect(GLOBAL_OBJ.__SENTRY_ORCHESTRION__?.runtime).toEqual(['mysql']);
  });

  it('leaves files without a transform to Bun', () => {
    vi.stubGlobal('Bun', { version: '1.5.0', plugin: pluginMock });

    registerBunRuntimeInjection();

    expect(onLoadCallback()({ path: join(fixtureDir, 'node_modules', 'mysql', 'index.js') })).toBeUndefined();
    expect(GLOBAL_OBJ.__SENTRY_ORCHESTRION__?.runtime).toEqual([]);
  });

  it('does nothing outside of Bun', () => {
    registerBunRuntimeInjection();

    expect(pluginMock).not.toHaveBeenCalled();
    expect(GLOBAL_OBJ.__SENTRY_ORCHESTRION__).toEqual({});
  });

  it('marks runtime injection unavailable when `Bun.plugin()` throws', () => {
    vi.stubGlobal('Bun', {
      version: '1.5.0',
      plugin: () => {
        throw new Error('boom');
      },
    });

    expect(() => registerBunRuntimeInjection()).not.toThrow();
    expect(GLOBAL_OBJ.__SENTRY_ORCHESTRION__).toEqual({ runtimeUnavailable: true });
  });

  it.each(['1.4.4', '1.4.5'])('registers nothing on Bun %s, which loses CommonJS exports', version => {
    vi.stubGlobal('Bun', { version, plugin: pluginMock });

    registerBunRuntimeInjection();

    expect(pluginMock).not.toHaveBeenCalled();
    expect(registerHooksMock).not.toHaveBeenCalled();
    expect(GLOBAL_OBJ.__SENTRY_ORCHESTRION__).toEqual({ runtimeUnavailable: true });
  });
});
