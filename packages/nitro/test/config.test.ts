import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sentryNitro } from '@sentry/node/nitro';
import type { NitroConfig } from 'nitro/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupSentryNitroModule, withSentryConfig } from '../src/config';

const CACHE_PLUGIN = 'sentry-nitro-cache-instrumentation';
const RUNTIME_PLUGIN_ID = '#sentry/nitro-plugin';

type Module = { name: string; setup: (nitro: unknown) => void };
type Hook = { name: string; callback: (nitro: unknown, config: unknown) => void };

let rootDir: string;

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'sentry-nitro-config-'));
});

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true });
});

/** Installs the modules of a Nitro config the way Nitro does, on a Nitro build with the `rolldown` builder. */
function installModules(config: NitroConfig) {
  const hooks: Hook[] = [];
  const nitro = {
    options: {
      rootDir,
      dev: false,
      baseURL: '/',
      runtimeConfig: {},
      modules: config.modules,
      plugins: [] as string[],
      scanDirs: [],
      virtual: {} as Record<string, () => string>,
      tracingChannel: config.tracingChannel as unknown,
      output: { serverDir: join(rootDir, '.output/server') },
      _c12: { layers: [{ config }] },
    },
    meta: { version: '3.0.261103-rc' },
    logger: { warn: vi.fn() },
    hooks: { hook: (name: string, callback: Hook['callback']) => hooks.push({ name, callback }) },
  };

  for (const mod of config.modules as Module[]) {
    mod.setup(nitro);
  }

  const rolldown = { plugins: [] as Array<{ name: string }> };
  hooks.filter(hook => hook.name === 'build:config').forEach(hook => hook.callback(nitro, { rolldown }));

  return {
    nitro,
    transformPlugins: rolldown.plugins.map(plugin => plugin.name),
    hookNames: hooks.map(hook => hook.name),
    renderRuntimePlugin: () => nitro.options.virtual[RUNTIME_PLUGIN_ID]?.(),
  };
}

describe('withSentryConfig', () => {
  it('adds the Sentry modules after the existing ones', () => {
    const userModule = { name: 'user-module', setup: () => {} };

    const config = withSentryConfig({ modules: [userModule] });

    expect((config.modules as Module[]).map(mod => mod.name)).toEqual(['user-module', 'sentry-nitro', 'sentry']);
  });

  it('turns on the tracing channels when they are unset', () => {
    const { nitro } = installModules(withSentryConfig({}));

    expect(nitro.options.tracingChannel).toEqual({ srvx: true, h3: true, unstorage: true, db0: true });
    expect(nitro.options.plugins).toContain('#nitro/virtual/tracing');
  });

  it('keeps the tracing channels the user turned off', () => {
    const { nitro } = installModules(withSentryConfig({ tracingChannel: false } as NitroConfig));

    expect(nitro.options.tracingChannel).toBe(false);
  });

  it('sets up the shared Sentry Nitro module with the code transform and the server config', () => {
    writeFileSync(join(rootDir, 'sentry.server.config.ts'), '');

    const { nitro, transformPlugins, hookNames, renderRuntimePlugin } = installModules(withSentryConfig({}));

    expect(nitro.options.plugins[0]).toBe(RUNTIME_PLUGIN_ID);
    expect(renderRuntimePlugin()).toContain(JSON.stringify(join(rootDir, 'sentry.server.config.ts')));
    expect(transformPlugins).toEqual([CACHE_PLUGIN, 'code-transformer']);
    expect(hookNames).toContain('compiled');
  });

  it('adds no code transform with `buildTimeInstrumentation: false`', () => {
    const { transformPlugins } = installModules(withSentryConfig({}, { buildTimeInstrumentation: false }));

    expect(transformPlugins).toEqual([CACHE_PLUGIN]);
  });

  it('imports no server config with `serverConfigFile: false`', () => {
    writeFileSync(join(rootDir, 'sentry.server.config.ts'), '');

    const { renderRuntimePlugin } = installModules(withSentryConfig({}, { serverConfigFile: false }));

    expect(renderRuntimePlugin()).not.toContain('sentry.server.config');
  });

  it('sets Sentry up once when the config also has `sentryNitro()`, and warns', () => {
    const { nitro, transformPlugins } = installModules(withSentryConfig({ modules: [sentryNitro()] }));

    expect(nitro.options.plugins.filter(plugin => plugin === RUNTIME_PLUGIN_ID)).toHaveLength(1);
    expect(transformPlugins).toEqual([CACHE_PLUGIN, 'code-transformer']);
    expect(nitro.logger.warn).toHaveBeenCalledOnce();
    expect(nitro.logger.warn).toHaveBeenCalledWith(expect.stringContaining('Sentry is set up more than once'));
  });
});

describe('setupSentryNitroModule', () => {
  it('sets up the shared Sentry Nitro module without the code transform or the server config', () => {
    writeFileSync(join(rootDir, 'sentry.server.config.ts'), '');

    const { nitro, transformPlugins, renderRuntimePlugin } = installModules(setupSentryNitroModule({}));

    expect(nitro.options.plugins[0]).toBe(RUNTIME_PLUGIN_ID);
    expect(renderRuntimePlugin()).not.toContain('sentry.server.config');
    expect(transformPlugins).toEqual([CACHE_PLUGIN]);
  });
});
