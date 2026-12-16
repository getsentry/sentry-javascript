import type { BuildEnvironmentOptions, Plugin } from 'vite';
import { sentryEnablesSourceMaps } from './sentryEnablesSourceMaps';
import type { SentryTanstackStartOptions } from './sentryTanstackStart';
import type { SourceMapState } from './sourceMaps';

type BundlerSourceMapConfig = { output?: { sourcemap?: unknown } };

type NitroSourceMapConfig = {
  sourcemap?: unknown;
  rollupConfig?: BundlerSourceMapConfig;
  rolldownConfig?: BundlerSourceMapConfig;
};

/** The parts of the Nitro instance that this plugin uses. */
type Nitro = {
  options: {
    sourcemap: unknown;
    experimental: { sourcemapMinify?: false };
    // c12 keeps each config source that Nitro merged: the `nitro()` options, `nitro.config.ts`, presets and more.
    // It is internal until Nitro exposes the layers: https://github.com/nitrojs/nitro/issues/4771
    _c12?: { layers?: { config?: NitroSourceMapConfig | null }[] };
  };
};

/**
 * Keeps the sources in the source maps of Nitro's server build. Enables these source maps, unless a Nitro config
 * source or `build.rolldownOptions.output.sourcemap` of the Vite config sets them, or the Vite config disables them.
 */
export function makeEnableNitroSourceMapsPlugin(
  options: SentryTanstackStartOptions,
  state: SourceMapState,
): Plugin & {
  nitro: { name: string; setup: (nitro: Nitro) => void };
} {
  let viteConfigPreventsSourceMaps = false;

  return {
    name: 'sentry-tanstackstart-nitro-source-maps',
    apply: 'build',
    // The `config` hook must run before the one of `nitro/vite`, which runs the Nitro modules.
    enforce: 'pre',
    config(viteConfig) {
      state.sdkEnabledNitroSourceMaps = false;
      // Nitro overrides `build.sourcemap` for its environments, but `false` shows that the user wants no source maps.
      viteConfigPreventsSourceMaps =
        viteConfig.build?.sourcemap === false || hasOutputSourceMapSetting(viteConfig.build);
    },
    // `nitro/vite` installs the Nitro module of each Vite plugin after it merged all config sources.
    nitro: {
      name: 'sentry-tanstackstart-nitro-source-maps',
      setup(nitro) {
        // Otherwise Nitro removes `sourcesContent` from its source maps, and `mappings` from maps with only
        // `node_modules` sources. Nitro only allows `false`.
        nitro.options.experimental.sourcemapMinify = false;

        const layers = nitro.options._c12?.layers;
        // Without the config sources, Sentry cannot tell if the user disabled source maps.
        if (
          !layers ||
          viteConfigPreventsSourceMaps ||
          layers.some(layer => hasNitroSourceMapSetting(layer.config)) ||
          !sentryEnablesSourceMaps(options)
        ) {
          return;
        }

        nitro.options.sourcemap = 'hidden';
        state.sdkEnabledNitroSourceMaps = true;
        logDebug(
          options.debug,
          "Enabled source map generation for the Nitro server build with `nitro.sourcemap: 'hidden'`.",
        );
      },
    },
  };
}

/** `output.sourcemap` of the bundler config overrides `build.sourcemap` in the build output. */
export function hasOutputSourceMapSetting(
  build: Pick<BuildEnvironmentOptions, 'rolldownOptions' | 'rollupOptions'> | undefined,
): boolean {
  // Vite 8 still accepts `rollupOptions` in the user config.
  // oxlint-disable-next-line typescript/no-deprecated
  return [build?.rolldownOptions?.output ?? [], build?.rollupOptions?.output ?? []]
    .flat()
    .some(output => output.sourcemap !== undefined);
}

/** In a Nitro config, `output.sourcemap` of the bundler config overrides `sourcemap` in the build output. */
function hasNitroSourceMapSetting(config: NitroSourceMapConfig | null | undefined): boolean {
  return [config?.sourcemap, config?.rollupConfig?.output?.sourcemap, config?.rolldownConfig?.output?.sourcemap].some(
    setting => setting !== undefined,
  );
}

/** Logs a message when the `debug` option is enabled. */
export function logDebug(debug: boolean | undefined, message: string): void {
  if (debug) {
    console.log(`[Sentry] ${message}`);
  }
}
