import { sentryVitePlugin, type SentryVitePluginApi } from '../../src/vite';
import type { Plugin, SourceMap } from 'rollup';
import { runInNewContext } from 'node:vm';
import { describe, it, expect, test, beforeEach, vi } from 'vitest';

test('Vite plugin should exist', () => {
  expect(sentryVitePlugin).toBeDefined();
  expect(typeof sentryVitePlugin).toBe('function');
});

describe('sentryVitePlugin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns an array of Vite plugins', () => {
    const plugins = sentryVitePlugin({
      authToken: 'test-token',
      org: 'test-org',
      project: 'test-project',
    });

    expect(Array.isArray(plugins)).toBe(true);

    const pluginNames = plugins.map(plugin => plugin.name);

    expect(pluginNames).toEqual([
      'sentry-vite-plugin',
      'sentry-vite-transform',
      'sentry-vite-module-versions',
      'sentry-vite-upload-staging',
    ]);
  });

  it('adds no transform plugin with `autoInstrument: false`', () => {
    const plugins = sentryVitePlugin({ telemetry: false, autoInstrument: false });

    expect(plugins.map(plugin => plugin.name)).not.toContain('sentry-vite-transform');
  });

  it('only transforms script modules outside node_modules for the React Router target', () => {
    const plugins = sentryVitePlugin({ telemetry: false });
    const transform = plugins.find(plugin => plugin.name === 'sentry-vite-transform')?.transform as {
      filter: { id: { include: RegExp[]; exclude: RegExp[] } };
    };
    const { include, exclude } = transform.filter.id;
    const ids = ['/src/main.tsx', '/src/router.js?v=1', '/src/styles.css', '/node_modules/react-router/index.js'];

    expect(
      ids.filter(id => include.some(pattern => pattern.test(id)) && !exclude.some(pattern => pattern.test(id))),
    ).toEqual(['/src/main.tsx', '/src/router.js?v=1']);
  });

  it('replaces the module versions placeholder only in its own plugin, for server environments', () => {
    const plugins = sentryVitePlugin({ telemetry: false });
    const main = plugins.find(plugin => plugin.name === 'sentry-vite-plugin');
    const moduleVersions = plugins.find(plugin => plugin.name === 'sentry-vite-module-versions') as unknown as {
      applyToEnvironment: (environment: { config: { consumer: string } }) => boolean;
      transform: { filter: { code: string } };
    };

    expect(main).not.toHaveProperty('transform');
    expect(moduleVersions.transform.filter.code).toBe('__SENTRY_SERVER_MODULES__');
    expect(moduleVersions.applyToEnvironment({ config: { consumer: 'server' } })).toBe(true);
    expect(moduleVersions.applyToEnvironment({ config: { consumer: 'client' } })).toBe(false);
  });

  it('injects debug IDs and uploads in no environment that a plugin skips through `api.skipEnvironment`', () => {
    type Environment = { name: string; config: object };
    const plugins = sentryVitePlugin({ telemetry: false, reactComponentAnnotation: { enabled: true } });
    const pluginNamed = (name: string) =>
      plugins.find(plugin => plugin.name === name) as unknown as {
        api?: SentryVitePluginApi;
        applyToEnvironment?: (environment: Environment) => boolean;
      };
    const ssr = { name: 'ssr', config: { consumer: 'server' } };
    const client = { name: 'client', config: { consumer: 'client' } };

    expect(pluginNamed('sentry-vite-plugin').applyToEnvironment!(ssr)).toBe(true);

    pluginNamed('sentry-vite-plugin').api!.skipEnvironment(environment => environment.name === 'ssr');

    for (const name of ['sentry-vite-plugin', 'sentry-vite-upload-staging']) {
      expect(pluginNamed(name).applyToEnvironment!(ssr)).toBe(false);
      expect(pluginNamed(name).applyToEnvironment!(client)).toBe(true);
    }
    expect(pluginNamed('sentry-vite-transform')).not.toHaveProperty('applyToEnvironment');
  });

  it('applies the module versions plugin to every environment with `injectModuleVersions: true`', () => {
    const plugins = sentryVitePlugin({ telemetry: false, injectModuleVersions: true });

    expect(plugins.find(plugin => plugin.name === 'sentry-vite-module-versions')).not.toHaveProperty(
      'applyToEnvironment',
    );
  });

  it('adds no module versions plugin with `injectModuleVersions: false`', () => {
    const plugins = sentryVitePlugin({ telemetry: false, injectModuleVersions: false });

    expect(plugins.map(plugin => plugin.name)).not.toContain('sentry-vite-module-versions');
  });

  it('returns an array of Vite pluginswhen unplugin returns a single plugin', () => {
    const plugins = sentryVitePlugin({
      authToken: 'test-token',
      org: 'test-org',
      project: 'test-project',
      disable: true, // This causes unplugin to return only the noop plugin
    });

    expect(Array.isArray(plugins)).toBe(true);
    expect(plugins.length).toBeGreaterThanOrEqual(1);
    expect(plugins[0]).toHaveProperty('name');
  });

  it('hands the bundle size flags to Vite as `define`', () => {
    const [plugin] = sentryVitePlugin({
      telemetry: false,
      bundleSizeOptimizations: { excludeDebugStatements: true, excludeReplayIframe: true },
    }) as Array<Plugin & { config?: { order: string; handler: () => unknown } }>;

    expect(plugin?.config?.handler()).toEqual({ define: { __SENTRY_DEBUG__: false, __RRWEB_EXCLUDE_IFRAME__: true } });
    expect(plugin?.transform).toBeUndefined();
  });

  it('defines `__SENTRY_TRACING__` for each environment, as `false` only where it is excluded', () => {
    type DefineHooks = {
      config?: { order: string; handler: () => unknown };
      configEnvironment: (name: string, config: { consumer?: string }) => unknown;
    };
    const [plugin] = sentryVitePlugin({
      telemetry: false,
      bundleSizeOptimizations: { excludeDebugStatements: true, excludeTracing: { client: true } },
    }) as unknown as DefineHooks[];

    expect(plugin?.config?.handler()).toEqual({ define: { __SENTRY_DEBUG__: false } });
    expect(plugin?.configEnvironment('client', {})).toEqual({ define: { __SENTRY_TRACING__: false } });
    expect(plugin?.configEnvironment('ssr', {})).toEqual({ define: { __SENTRY_TRACING__: true } });
    expect(plugin?.configEnvironment('browser', { consumer: 'client' })).toEqual({
      define: { __SENTRY_TRACING__: false },
    });

    const [serverPlugin] = sentryVitePlugin({
      telemetry: false,
      bundleSizeOptimizations: { excludeTracing: { server: true } },
    }) as unknown as DefineHooks[];

    expect(serverPlugin?.config?.handler()).toBeUndefined();
    expect(serverPlugin?.configEnvironment('client', {})).toEqual({ define: { __SENTRY_TRACING__: true } });
    expect(serverPlugin?.configEnvironment('ssr', {})).toEqual({ define: { __SENTRY_TRACING__: false } });
  });

  it('defines `__SENTRY_TRACING__` for every environment when it is excluded from all of them', () => {
    const [plugin] = sentryVitePlugin({
      telemetry: false,
      bundleSizeOptimizations: { excludeTracing: { client: true, server: true } },
    }) as Array<Plugin & { config?: { order: string; handler: () => unknown } }>;

    expect(plugin?.config?.handler()).toEqual({ define: { __SENTRY_TRACING__: false } });
    expect(plugin).not.toHaveProperty('configEnvironment');
  });

  it('adds no `define` without bundle size flags', () => {
    const [plugin] = sentryVitePlugin({ telemetry: false }) as Array<
      Plugin & { config?: { order: string; handler: () => unknown } }
    >;

    expect(plugin?.config).toBeUndefined();
  });

  it('only transforms JSX modules for component annotation', () => {
    const plugins = sentryVitePlugin({
      telemetry: false,
      autoInstrument: false,
      reactComponentAnnotation: { enabled: true },
      bundleSizeOptimizations: { excludeDebugStatements: true },
    }) as Array<Plugin & { enforce?: string }>;
    const { filter } = plugins[1]?.transform as { filter: { id: { include: RegExp[]; exclude: RegExp[] } } };

    expect(plugins.map(plugin => [plugin.name, plugin.enforce])).toEqual([
      ['sentry-vite-plugin', 'pre'],
      ['sentry-vite-transform', 'pre'],
      ['sentry-vite-module-versions', 'pre'],
      ['sentry-vite-upload-staging', 'post'],
    ]);
    expect(plugins[0]?.transform).toBeUndefined();

    const ids = [
      '/src/app.jsx',
      '/src/app.tsx',
      '/src/app.tsx?v=1',
      '/src/app.js',
      '/src/app.ts',
      '/node_modules/@sentry/core/build/esm/debug-build.js',
    ];

    const { include, exclude } = filter.id;
    expect(
      ids.filter(id => include.some(pattern => pattern.test(id)) && !exclude.some(pattern => pattern.test(id))),
    ).toEqual(['/src/app.jsx', '/src/app.tsx', '/src/app.tsx?v=1']);
  });

  it.each([
    ['when the directive has no semicolon', '"use strict"\n'],
    ['when another directive precedes it', '"use client";\n"use strict";\n'],
    ['after an escaped CRLF in an earlier directive', '"not strict\\\r\n";\n"use strict";\n'],
    ['before an identifier prefixed with an operator keyword', '"use strict"\nin$foo: ;\n'],
  ])('preserves strict mode %s', (_description, codePrefix) => {
    const [plugin] = sentryVitePlugin({ release: { inject: false }, telemetry: false }) as Array<Plugin>;
    const renderChunk = plugin?.renderChunk as (
      code: string,
      chunkInfo: { fileName: string },
    ) => { code: string; map: SourceMap } | null;
    const code = `${codePrefix}globalThis.strictModePreserved = (function () { return this; })() === undefined;`;

    const result = renderChunk(code, { fileName: 'bundle.js' });
    const context: { strictModePreserved?: boolean; _sentryDebugIds?: Record<string, string> } = {};

    expect(result).not.toBeNull();
    runInNewContext(result?.code ?? '', context);

    expect(context.strictModePreserved).toBe(true);
    expect(Object.keys(context._sentryDebugIds ?? {})).toHaveLength(1);
  });
});
