import type { Nitro } from 'nitropack';
import { describe, expect, it, vi } from 'vitest';
import { addServerConfigToBuild } from '../../src/vite/addServerConfig';
import { addMiddlewareInstrumentation } from '../../src/vite/middlewareConfig';
import { addCacheStorageInstrumentation } from '../../src/vite/storageConfig';

vi.mock('@nuxt/kit', () => ({
  addNitroPlugin: vi.fn(),
  addServerImports: vi.fn(),
  addTemplate: vi.fn(),
  createResolver: () => ({ resolve: (path: string) => `/module/${path.replace('./', '')}` }),
}));

vi.mock('../../src/vendor/server-template', () => ({
  addServerTemplate: vi.fn(),
}));

type BundlerConfig = { plugins?: unknown };
type Hook = (nitro: Nitro, config: unknown) => void;

function createNitro(version: string): { nitro: Nitro; hooks: Map<string, Hook> } {
  const hooks = new Map<string, Hook>();
  const nitro = {
    meta: { version },
    options: {},
    hooks: { hook: (name: string, callback: Hook) => hooks.set(name, callback) },
  } as unknown as Nitro;
  return { nitro, hooks };
}

function pluginNames(config: BundlerConfig): string[] {
  return (config.plugins as Array<{ name: string }>).map(plugin => plugin.name);
}

describe.each([
  [
    'addMiddlewareInstrumentation',
    (nitro: Nitro) => addMiddlewareInstrumentation(nitro, true),
    'sentry-nuxt-middleware-instrumentation',
  ],
  [
    'addCacheStorageInstrumentation',
    (nitro: Nitro) => addCacheStorageInstrumentation(nitro),
    'sentry-nuxt-cache-storage-instrumentation',
  ],
  [
    'addServerConfigToBuild',
    (nitro: Nitro) => addServerConfigToBuild({}, nitro, '/app/sentry.server.config.ts'),
    'rollup-plugin-inject-sentry-server-config',
  ],
])('%s', (_name, addPlugin, pluginName) => {
  // Nitro 3 release candidates warn on every build that a module uses the deprecated `rollup:before` hook.
  it.each(['3.0.261103-rc', '3.0.0'])('adds the plugin in `build:config` on Nitro %s', version => {
    const { nitro, hooks } = createNitro(version);
    addPlugin(nitro);

    expect([...hooks.keys()]).toEqual(['build:config']);

    const rolldown: BundlerConfig = { plugins: { name: 'user-plugin' } };
    hooks.get('build:config')!(nitro, { builder: 'rolldown', rolldown });
    expect(pluginNames(rolldown)).toEqual(['user-plugin', pluginName]);

    const rollup: BundlerConfig = {};
    hooks.get('build:config')!(nitro, { builder: 'vite', rollup });
    expect(pluginNames(rollup)).toEqual([pluginName]);
  });

  it('adds nothing for a builder without a Rollup-compatible config', () => {
    const { nitro, hooks } = createNitro('3.0.261103-rc');
    addPlugin(nitro);

    expect(() => hooks.get('build:config')!(nitro, { builder: 'rspack', rspack: {} })).not.toThrow();
  });

  // Nitro 2 and the Nitro 3 betas have no `build:config` hook. Nightlies keep `rollup:before`, because older ones lack it.
  it.each(['2.13.4', '3.0.260903-beta', '3.0.1-20261015-090459-9d34a3c1', '3.0.1-20261208-013017-a8929855'])(
    'adds the plugin in `rollup:before` on Nitro %s',
    version => {
      const { nitro, hooks } = createNitro(version);
      addPlugin(nitro);

      expect([...hooks.keys()]).toEqual(['rollup:before']);

      const rollupConfig: BundlerConfig = { plugins: [{ name: 'user-plugin' }] };
      hooks.get('rollup:before')!(nitro, rollupConfig);
      expect(pluginNames(rollupConfig)).toEqual(['user-plugin', pluginName]);
    },
  );
});
