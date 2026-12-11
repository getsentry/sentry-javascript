import * as fs from 'fs';
import * as path from 'path';
import { build, type Rollup } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDisabledSourcemapsOptions, type Options } from '../../src/core';
import { sentryVitePlugin } from '../../src/vite';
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
      wrappedBy: 'wrapCreateBrowserRouter',
      matchRoutesFrom: 'react-router-dom',
    });
    expect(routers.memory).toEqual({
      kind: 'memory',
      routes: [{ path: '/memory' }],
      wrappedBy: 'wrapCreateMemoryRouter',
      matchRoutesFrom: 'react-router-dom',
    });
    expect(routers.Routes).toEqual({
      wrappedBy: 'wrapReactRouterRouting',
      original: 'Routes',
      functions: ['useLocation', 'useNavigationType', 'createRoutesFromChildren', 'matchRoutes'],
    });
    expect(routers.useRoutes).toEqual({
      wrappedBy: 'wrapUseRoutes',
      original: 'useRoutes',
      functions: ['useLocation', 'useNavigationType', 'matchRoutes'],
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
    root = createReactRouterProject({ sentryReact: { version: '11.2.0-beta.1', wrappers: true } });

    const routers = runAndReadRouters(await buildApp({}));

    expect(routers.browser?.wrappedBy).toBe('wrapCreateBrowserRouter');
    expect(routers.memory?.wrappedBy).toBe('wrapCreateMemoryRouter');
  });

  it('leaves the routers alone with an @sentry/react older than 10.59.0 and does not warn', async () => {
    root = createReactRouterProject({ sentryReact: { version: '10.58.0', wrappers: false } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const routers = runAndReadRouters(await buildApp({ debug: true }));

    expect(routers.browser).toEqual({ kind: 'browser', routes: [{ path: '/' }] });
    expect(routers.memory).toEqual({ kind: 'memory', routes: [{ path: '/memory' }] });
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('auto-instrument'));
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('(@sentry/react 10.58.0 is older than 10.59.0)'));
  });

  it('builds an app without @sentry/react and does not warn', async () => {
    root = createReactRouterProject({ sentryReact: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const routers = runAndReadRouters(await buildApp({}));

    expect(routers.browser?.wrappedBy).toBeUndefined();
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('auto-instrument'));
  });

  it('reports an app without @sentry/react in debug mode', async () => {
    root = createReactRouterProject({ sentryReact: false });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    await buildApp({ debug: true });

    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('Could not auto-instrument createBrowserRouter() (@sentry/react is not installed)'),
    );
  });
});
