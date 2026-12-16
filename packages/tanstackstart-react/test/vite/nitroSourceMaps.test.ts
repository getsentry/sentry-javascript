// @vitest-environment node
import type { UserConfig } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeEnableNitroSourceMapsPlugin } from '../../src/vite/nitroSourceMaps';
import { createSourceMapState } from '../../src/vite/sourceMaps';

// Sentry only turns source maps on when the plugin can upload them.
beforeEach(() => {
  vi.stubEnv('SENTRY_AUTH_TOKEN', 'token');
  vi.stubEnv('SENTRY_ORG', 'org');
  vi.stubEnv('SENTRY_PROJECT', 'project');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Nitro source map config', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  type NitroConfig = {
    sourcemap?: unknown;
    rollupConfig?: { output?: { sourcemap?: unknown } };
    rolldownConfig?: { output?: { sourcemap?: unknown } };
  };

  /** Runs the Nitro module with the config sources that Nitro merged, e.g. the `nitro()` options and `nitro.config.ts`. */
  function setup(
    layers: NitroConfig[] | undefined,
    { debug, viteConfig = {} }: { debug?: boolean; viteConfig?: UserConfig } = {},
  ) {
    const state = createSourceMapState();
    const plugin = makeEnableNitroSourceMapsPlugin({ debug }, state);
    (plugin.config as (config: UserConfig) => void)(viteConfig);
    const nitro = {
      options: { sourcemap: false, experimental: {}, _c12: layers && { layers: layers.map(config => ({ config })) } },
    };
    plugin.nitro.setup(nitro);

    return { state, nitroOptions: { sourcemap: nitro.options.sourcemap, experimental: nitro.options.experimental } };
  }

  it('enables hidden source maps with their sources when no config source sets them', () => {
    const { state, nitroOptions } = setup([{}, {}]);

    expect(nitroOptions).toEqual({ sourcemap: 'hidden', experimental: { sourcemapMinify: false } });
    expect(state.sdkEnabledNitroSourceMaps).toBe(true);
  });

  it('keeps the source maps off without an auth token, with the sources', () => {
    vi.stubEnv('SENTRY_AUTH_TOKEN', '');
    const { state, nitroOptions } = setup([{}, {}]);

    expect(nitroOptions).toEqual({ sourcemap: false, experimental: { sourcemapMinify: false } });
    expect(state.sdkEnabledNitroSourceMaps).toBe(false);
  });

  it.each([false, true, 'hidden'])(
    'keeps the setting `sourcemap: %s` of a config source, with the sources',
    sourcemap => {
      const { state, nitroOptions } = setup([{}, { sourcemap }]);

      expect(nitroOptions).toEqual({ sourcemap: false, experimental: { sourcemapMinify: false } });
      expect(state.sdkEnabledNitroSourceMaps).toBe(false);
    },
  );

  it.each([
    { label: '`rollupConfig.output.sourcemap`', layer: { rollupConfig: { output: { sourcemap: true } } } },
    { label: '`rolldownConfig.output.sourcemap`', layer: { rolldownConfig: { output: { sourcemap: false } } } },
  ])('keeps the source maps when a config source sets $label', ({ layer }) => {
    const { state, nitroOptions } = setup([{}, layer]);

    expect(nitroOptions).toEqual({ sourcemap: false, experimental: { sourcemapMinify: false } });
    expect(state.sdkEnabledNitroSourceMaps).toBe(false);
  });

  it.each([
    { label: '`build.sourcemap: false`', build: { sourcemap: false } },
    { label: '`build.rolldownOptions.output.sourcemap`', build: { rolldownOptions: { output: { sourcemap: true } } } },
  ])('keeps the source maps when the Vite config sets $label', ({ build }) => {
    const { state, nitroOptions } = setup([{}], { viteConfig: { build } });

    expect(nitroOptions).toEqual({ sourcemap: false, experimental: { sourcemapMinify: false } });
    expect(state.sdkEnabledNitroSourceMaps).toBe(false);
  });

  it('enables source maps when the Vite config sets `build.sourcemap: true`, which Nitro overrides', () => {
    const { state, nitroOptions } = setup([{}], { viteConfig: { build: { sourcemap: true } } });

    expect(nitroOptions).toEqual({ sourcemap: 'hidden', experimental: { sourcemapMinify: false } });
    expect(state.sdkEnabledNitroSourceMaps).toBe(true);
  });

  it('does not enable source maps when Nitro does not expose its config sources', () => {
    const { state, nitroOptions } = setup(undefined);

    expect(nitroOptions).toEqual({ sourcemap: false, experimental: { sourcemapMinify: false } });
    expect(state.sdkEnabledNitroSourceMaps).toBe(false);
  });

  it('logs that it enabled source maps in debug mode', () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    setup([], { debug: true });

    expect(consoleLogSpy).toHaveBeenCalledWith(
      "[Sentry] Enabled source map generation for the Nitro server build with `nitro.sourcemap: 'hidden'`.",
    );
  });
});
