import * as fs from 'fs';
import * as path from 'path';
import { webpack } from 'webpack';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Options } from '../../src/core';
import { sentryWebpackPlugin } from '../../src/webpack/index';
import { createReactRouterProject, runAndReadRouters } from '../utils/react-router-project';

describe('React Router instrumentation (webpack)', () => {
  let root: string | undefined;

  afterEach(() => {
    vi.restoreAllMocks();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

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
          if (error || !stats || stats.hasErrors()) {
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
      wrappedBy: '_INTERNAL_wrapCreateBrowserRouter',
    });
    expect(routers.memory).toEqual({
      kind: 'memory',
      routes: [{ path: '/memory' }],
      wrappedBy: '_INTERNAL_wrapCreateMemoryRouter',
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

  it('builds an app whose @sentry/react has no router wrappers and keeps the original functions', async () => {
    root = createReactRouterProject({ sentryReact: 'old' });

    const routers = runAndReadRouters(await buildApp({}));

    expect(routers.browser).toEqual({ kind: 'browser', routes: [{ path: '/' }] });
    expect(routers.memory).toEqual({ kind: 'memory', routes: [{ path: '/memory' }] });
  });

  it('builds an app without @sentry/react and does not warn', async () => {
    root = createReactRouterProject({ sentryReact: 'none' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const routers = runAndReadRouters(await buildApp({}));

    expect(routers.browser?.wrappedBy).toBeUndefined();
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('auto-instrument'));
  });

  it('reports an app without @sentry/react in debug mode', async () => {
    root = createReactRouterProject({ sentryReact: 'none' });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    await buildApp({ debug: true });

    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('Could not auto-instrument createBrowserRouter() (@sentry/react is not installed)'),
    );
  });
});
