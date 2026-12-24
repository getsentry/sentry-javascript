import * as fs from 'fs';
import * as path from 'path';
import { webpack } from 'webpack';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Options } from '../../src/core';
import { sentryWebpackPlugin } from '../../src/webpack/index';
import { LIB_VERSION } from '../../src/core/version';
import { createReactRouterProject, runAndReadRouters } from '../utils/react-router-project';

describe('React Router instrumentation (webpack)', () => {
  let root: string | undefined;

  afterEach(() => {
    vi.restoreAllMocks();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** Builds `src/main.js`, and fails on a warning of the bundler. */
  function buildApp(pluginOptions: Options): Promise<string> {
    const outDir = path.join(root as string, 'dist');
    return new Promise((resolve, reject) => {
      webpack(
        {
          mode: 'none',
          context: root,
          entry: './src/main.js',
          output: { path: outDir, filename: 'main.js' },
          plugins: [
            sentryWebpackPlugin({ telemetry: false, release: { create: false, inject: false }, ...pluginOptions }),
          ],
        },
        (error, stats) => {
          if (error || !stats || stats.hasErrors() || stats.hasWarnings()) {
            reject(error ?? new Error(stats?.toString() ?? 'no stats'));
            return;
          }
          resolve(fs.readFileSync(path.join(outDir, 'main.js'), 'utf8'));
        },
      );
    });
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
      wrappedBy: 'autoInstrumentCreateMemoryRouter',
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
    expect(routers.memory?.wrappedBy).toBe('autoInstrumentCreateMemoryRouter');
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
        `[sentry-webpack-plugin] Warning: @sentry/react 10.58.0 is older than the Sentry bundler plugin ${LIB_VERSION}, ` +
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
});
