import type * as nitroVite from '@sentry/server-utils/nitro/vite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sentryEsbuildPlugin } from '../../src/bundler-plugin/esbuild';
import { sentryRollupPlugin } from '../../src/bundler-plugin/rollup';
import { sentryVitePlugin } from '../../src/bundler-plugin/vite';
import { sentryWebpackPlugin } from '../../src/bundler-plugin/webpack';

const orchestrionVite = vi.fn(() => ({ name: 'sentry-orchestrion-vite' }));
const orchestrionRollup = vi.fn(() => ({ name: 'sentry-orchestrion-rollup' }));
const orchestrionEsbuildSetup = vi.fn();
const orchestrionWebpackApply = vi.fn();
const sentryNitroVitePlugins = vi.fn((_options: unknown, _createBuildPluginManager: unknown) => [
  { name: 'sentry-nitro' },
]);

vi.mock('@sentry/bundler-plugins/vite', () => ({ sentryVitePlugin: () => [{ name: 'sentry-vite' }] }));
vi.mock('@sentry/bundler-plugins/rollup', () => ({ sentryRollupPlugin: () => [{ name: 'sentry-rollup' }] }));
vi.mock('@sentry/bundler-plugins/esbuild', () => ({
  sentryEsbuildPlugin: () => ({ name: 'sentry-esbuild', setup: vi.fn() }),
}));
vi.mock('@sentry/bundler-plugins/webpack', () => ({ sentryWebpackPlugin: () => ({ apply: vi.fn() }) }));

vi.mock('@sentry/server-utils/orchestrion/vite', () => ({ sentryOrchestrionPlugin: () => orchestrionVite() }));
vi.mock('@sentry/server-utils/nitro/vite', async importOriginal => ({
  ...(await importOriginal<typeof nitroVite>()),
  sentryNitroVitePlugins: (options: unknown, createBuildPluginManager: unknown) =>
    sentryNitroVitePlugins(options, createBuildPluginManager),
}));
vi.mock('@sentry/server-utils/orchestrion/rollup', () => ({ sentryOrchestrionPlugin: () => orchestrionRollup() }));
vi.mock('@sentry/server-utils/orchestrion/esbuild', () => ({
  sentryOrchestrionPlugin: () => ({ name: 'sentry-orchestrion-esbuild', setup: orchestrionEsbuildSetup }),
}));
vi.mock('@sentry/server-utils/orchestrion/webpack', () => ({
  sentryOrchestrionWebpackPlugin: () => ({ apply: orchestrionWebpackApply }),
}));

describe('@sentry/node bundler plugins', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The wrappers always wire in the orchestrion plugin. Opting out via
  // `buildTimeInstrumentation: false` is handled inside the orchestrion plugin
  // itself (covered in @sentry/server-utils), which returns an inert plugin.
  it('vite includes the orchestrion plugin', () => {
    const plugins = sentryVitePlugin();
    expect(plugins.map(p => p.name)).toContain('sentry-orchestrion-vite');
  });

  it('vite includes the Nitro plugins with the build options and the `nitro` options', () => {
    const plugins = sentryVitePlugin({
      org: 'my-org',
      url: 'https://sentry.example.com',
      nitro: { serverConfigFile: 'server/sentry.ts' },
    });

    expect(sentryNitroVitePlugins).toHaveBeenCalledWith(
      expect.objectContaining({
        org: 'my-org',
        sentryUrl: 'https://sentry.example.com',
        serverConfigFile: 'server/sentry.ts',
      }),
      expect.any(Function),
    );
    expect(plugins.map(p => p.name)).toContain('sentry-nitro');
  });

  it('vite gives the Nitro module no build plugin manager with `disable: true`, so it uploads no server source maps', () => {
    sentryVitePlugin({ disable: true });

    expect(sentryNitroVitePlugins).toHaveBeenCalledWith(expect.anything(), undefined);
  });

  it('rollup includes the orchestrion plugin', () => {
    const plugins = sentryRollupPlugin();
    expect(plugins.map(p => p.name)).toContain('sentry-orchestrion-rollup');
  });

  it('esbuild runs the orchestrion setup', async () => {
    await sentryEsbuildPlugin().setup({} as never);
    expect(orchestrionEsbuildSetup).toHaveBeenCalledTimes(1);
  });

  it('webpack applies the orchestrion plugin', () => {
    sentryWebpackPlugin().apply({} as never);
    expect(orchestrionWebpackApply).toHaveBeenCalledTimes(1);
  });
});
