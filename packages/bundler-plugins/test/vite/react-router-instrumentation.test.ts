import * as fs from 'fs';
import * as path from 'path';
import { build, type Rollup } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Options } from '../../src/core';
import { sentryVitePlugin } from '../../src/vite';
import { createReactRouterProject, runAndReadRouters } from '../utils/react-router-project';

describe('React Router instrumentation (vite)', () => {
  let root: string | undefined;

  afterEach(() => {
    vi.restoreAllMocks();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  async function buildApp(pluginOptions: Options): Promise<string> {
    const output = (await build({
      configFile: false,
      logLevel: 'silent',
      root,
      plugins: sentryVitePlugin({ telemetry: false, release: { create: false, inject: false }, ...pluginOptions }),
      build: {
        write: false,
        minify: false,
        lib: { entry: path.join(root as string, 'src/main.js'), formats: ['iife'], name: 'App' },
      },
    })) as Rollup.RollupOutput[];
    const chunk = output[0]?.output.find(file => file.type === 'chunk');
    return chunk?.type === 'chunk' ? chunk.code : '';
  }

  it('wraps the routers that the app creates', async () => {
    root = createReactRouterProject();

    const routers = runAndReadRouters(await buildApp({ reactRouterInstrumentation: { enabled: true } }));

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

  it('leaves the routers alone without the option', async () => {
    root = createReactRouterProject();

    const routers = runAndReadRouters(await buildApp({}));

    expect(routers.browser?.wrappedBy).toBeUndefined();
    expect(routers.memory?.wrappedBy).toBeUndefined();
  });

  it('builds an app without @sentry/react and warns', async () => {
    root = createReactRouterProject({ withSentryReact: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const routers = runAndReadRouters(await buildApp({ reactRouterInstrumentation: { enabled: true } }));

    expect(routers.browser?.wrappedBy).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not auto-instrument createBrowserRouter() (@sentry/react is not installed)'),
    );
  });
});
