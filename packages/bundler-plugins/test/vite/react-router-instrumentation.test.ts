import * as fs from 'fs';
import * as path from 'path';
import { build, createServer, type Rollup } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVitest } from 'vitest/node';
import { getDisabledSourcemapsOptions, type Options } from '../../src/core';
import { sentryVitePlugin } from '../../src/vite';
import { LIB_VERSION } from '../../src/core/version';
import { createReactRouterProject, runAndReadRouters } from '../utils/react-router-project';

describe('React Router instrumentation (vite)', () => {
  let root: string | undefined;

  afterEach(() => {
    vi.restoreAllMocks();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** Builds `src/main.js`, and fails on a warning of the bundler. */
  async function buildApp(pluginOptions: Options): Promise<string> {
    const warnings: string[] = [];
    const output = (await build({
      configFile: false,
      logLevel: 'silent',
      root,
      plugins: sentryVitePlugin({ telemetry: false, release: { create: false, inject: false }, ...pluginOptions }),
      build: {
        write: false,
        minify: false,
        lib: { entry: path.join(root as string, 'src/main.js'), formats: ['iife'], name: 'App' },
        rollupOptions: { onwarn: warning => void warnings.push(warning.message) },
      },
    })) as Rollup.RollupOutput[];
    expect(warnings).toEqual([]);
    const chunk = output[0]?.output.find(file => file.type === 'chunk');
    return chunk?.type === 'chunk' ? chunk.code : '';
  }

  it.each([
    ['by default', {}],
    ['with autoInstrument: true', { autoInstrument: true }],
    ['with autoInstrument: {}', { autoInstrument: {} }],
    ['with autoInstrument: { reactRouter: true }', { autoInstrument: { reactRouter: true } }],
  ])('wraps the routers that the app creates %s', async (_name, pluginOptions: Options) => {
    root = createReactRouterProject();

    const routers = runAndReadRouters(await buildApp(pluginOptions));

    expect(routers.browser).toEqual({
      kind: 'browser',
      routes: [{ path: '/' }],
      wrappedBy: 'autoInstrumentCreateBrowserRouter',
    });
    expect(routers.memory).toEqual({
      kind: 'memory',
      routes: [{ path: '/memory' }],
    });
    expect(routers.Routes).toEqual({
      wrappedBy: 'autoInstrumentRoutes',
      original: 'Routes',
      functions: ['matchRoutes', 'useHref', 'useLocation', 'UNSAFE_RouteContext', 'createRoutesFromChildren'],
    });
    expect(routers.useRoutes).toEqual({
      wrappedBy: 'autoInstrumentUseRoutes',
      original: 'useRoutes',
      functions: ['matchRoutes', 'useHref', 'useLocation', 'UNSAFE_RouteContext'],
    });
  });

  it.each([
    ['autoInstrument: false', { autoInstrument: false }],
    ['autoInstrument: { reactRouter: false }', { autoInstrument: { reactRouter: false } }],
    ['the options of getDisabledSourcemapsOptions()', getDisabledSourcemapsOptions()],
  ])('leaves the routers alone with %s', async (_name, pluginOptions: Options) => {
    root = createReactRouterProject();

    const routers = runAndReadRouters(await buildApp(pluginOptions));

    expect(routers.browser?.wrappedBy).toBeUndefined();
    expect(routers.memory?.wrappedBy).toBeUndefined();
  });

  it('wraps the routers with a newer @sentry/react', async () => {
    root = createReactRouterProject({ sentryReact: { version: '99.0.0-beta.1', wrappers: true } });

    const routers = runAndReadRouters(await buildApp({}));

    expect(routers.browser?.wrappedBy).toBe('autoInstrumentCreateBrowserRouter');
  });

  it('warns once and leaves the routers alone with an older @sentry/react', async () => {
    root = createReactRouterProject({ sentryReact: { version: '10.58.0', wrappers: false } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const routers = runAndReadRouters(await buildApp({}));

    expect(routers.browser).toEqual({ kind: 'browser', routes: [{ path: '/' }] });
    expect(routers.memory).toEqual({ kind: 'memory', routes: [{ path: '/memory' }] });
    const warnings = warn.mock.calls.filter(([message]) => String(message).includes('React Router'));
    expect(warnings).toEqual([
      [
        `[sentry-vite-plugin] Warning: @sentry/react 10.58.0 is older than the Sentry bundler plugin ${LIB_VERSION}, ` +
          `so React Router was not instrumented. Update @sentry/react to ${LIB_VERSION}, or set autoInstrument: { reactRouter: false }.`,
      ],
    ]);
  });

  it('does not warn about an older @sentry/react with autoInstrument: { reactRouter: false }', async () => {
    root = createReactRouterProject({ sentryReact: { version: '10.58.0', wrappers: false } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await buildApp({ autoInstrument: { reactRouter: false } });

    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('React Router'));
  });

  it('builds an app without @sentry/react and does not warn', async () => {
    root = createReactRouterProject({ sentryReact: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const routers = runAndReadRouters(await buildApp({}));

    expect(routers.browser?.wrappedBy).toBeUndefined();
    expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/instrument/));
  });

  it('reports an app without @sentry/react in debug mode', async () => {
    root = createReactRouterProject({ sentryReact: false });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    await buildApp({ debug: true });

    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('Could not auto-instrument createBrowserRouter() (@sentry/react does not resolve)'),
    );
  });

  it('wraps the routers in the dev server', async () => {
    root = createReactRouterProject();
    const server = await createServer({
      configFile: false,
      logLevel: 'silent',
      root,
      plugins: sentryVitePlugin({ telemetry: false }),
      server: { middlewareMode: true, ws: false, watch: null },
    });

    try {
      expect((await server.transformRequest('/src/main.js'))?.code).toContain('autoInstrumentCreateBrowserRouter');
    } finally {
      await server.close();
    }
  });

  it('leaves the routers alone in Vitest', async () => {
    root = fs.realpathSync(createReactRouterProject());
    const vitest = await createVitest(
      'test',
      {
        root,
        config: false,
        watch: false,
        projects: [{ extends: true, plugins: sentryVitePlugin({ telemetry: false }), test: { name: 'project' } }],
      },
      { logLevel: 'silent', plugins: sentryVitePlugin({ telemetry: false }) },
    );

    try {
      const project = vitest.projects.find(({ name }) => name === 'project');
      for (const server of [vitest.vite, project?.vite]) {
        const code = (await server?.transformRequest('/src/main.js'))?.code;
        expect(code).toContain('createBrowserRouter');
        expect(code).not.toContain('autoInstrument');
      }
    } finally {
      await vitest.close();
    }
  });
});
