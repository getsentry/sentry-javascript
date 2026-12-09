import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sentryEsbuildPlugin } from '../../src/bundler-plugin/esbuild';
import { sentryRollupPlugin } from '../../src/bundler-plugin/rollup';
import { sentryVitePlugin } from '../../src/bundler-plugin/vite';
import { sentryWebpackPlugin } from '../../src/bundler-plugin/webpack';

const orchestrionVite = vi.fn(() => ({ name: 'sentry-orchestrion-vite' }));
const orchestrionRollup = vi.fn(() => ({ name: 'sentry-orchestrion-rollup' }));
const orchestrionEsbuildSetup = vi.fn();
const orchestrionWebpackApply = vi.fn();
const sentryNitroModule = { name: 'sentry', setup: vi.fn() };
const createSentryNitroModule = vi.fn((_options: unknown, _createOptions: unknown) => sentryNitroModule);

vi.mock('@sentry/bundler-plugins/vite', () => ({ sentryVitePlugin: () => [{ name: 'sentry-vite' }] }));
vi.mock('@sentry/bundler-plugins/rollup', () => ({ sentryRollupPlugin: () => [{ name: 'sentry-rollup' }] }));
vi.mock('@sentry/bundler-plugins/esbuild', () => ({
  sentryEsbuildPlugin: () => ({ name: 'sentry-esbuild', setup: vi.fn() }),
}));
vi.mock('@sentry/bundler-plugins/webpack', () => ({ sentryWebpackPlugin: () => ({ apply: vi.fn() }) }));

vi.mock('@sentry/server-utils/orchestrion/vite', () => ({ sentryOrchestrionPlugin: () => orchestrionVite() }));
vi.mock('@sentry/server-utils/nitro', () => ({
  createSentryNitroModule: (options: unknown, createOptions: unknown) =>
    createSentryNitroModule(options, createOptions),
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

  it('vite installs the Sentry Nitro module through its `nitro` property', () => {
    const nitroPlugin = sentryVitePlugin({ nitro: { serverConfigFile: 'server/sentry.ts' } }).find(
      p => p.name === 'sentry-nitro',
    );

    expect(createSentryNitroModule).toHaveBeenCalledWith(
      { serverConfigFile: 'server/sentry.ts' },
      { installedBy: 'vite' },
    );
    expect(nitroPlugin).toHaveProperty('nitro', sentryNitroModule);
  });

  describe('vite Nitro source maps', () => {
    function setupNitroSourceMaps(layers: { config?: Record<string, unknown> | null }[] | undefined) {
      const plugin = sentryVitePlugin().find(p => p.name === 'sentry-nitro-source-maps') as unknown as {
        nitro: { setup: (nitro: unknown) => void };
      };
      const options = { sourcemap: false as boolean | undefined, experimental: {}, _c12: layers && { layers } };
      plugin.nitro.setup({ options });
      return options;
    }

    it("unsets Nitro's `sourcemap` so that the Vite config controls it", () => {
      expect(setupNitroSourceMaps([{ config: { preset: 'node-server' } }, { config: null }]).sourcemap).toBeUndefined();
    });

    it.each([
      { sourcemap: false },
      { sourcemap: true },
      { rollupConfig: { output: { sourcemap: 'hidden' } } },
      { rolldownConfig: { output: { sourcemap: false } } },
    ])("keeps Nitro's `sourcemap` when a Nitro config source sets %o", config => {
      expect(setupNitroSourceMaps([{ config: {} }, { config }]).sourcemap).toBe(false);
    });

    it("keeps Nitro's `sourcemap` without the Nitro config sources", () => {
      expect(setupNitroSourceMaps(undefined).sourcemap).toBe(false);
    });

    it.each([[[{ config: {} }]], [[{ config: { sourcemap: true } }]], [undefined]])(
      'keeps `sourcesContent` in the source maps of Nitro (layers: %o)',
      layers => {
        expect(setupNitroSourceMaps(layers).experimental).toEqual({ sourcemapMinify: false });
      },
    );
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
