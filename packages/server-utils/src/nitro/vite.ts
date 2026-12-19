import { resolveSourceMapsFeatures } from '@sentry/core';
import type { VitePlugin } from '../orchestrion/bundler/vite';
import { createSentryNitroModule } from './module';
import type { SentryNitroModule, SentryNitroOptions } from './module';

export type SentryNitroVitePluginOptions = Pick<SentryNitroOptions, 'serverConfigFile'>;

/**
 * The Vite plugins that set up Sentry in a Nitro app (`nitro/vite`). They have no Vite hooks, only the `nitro` module
 * that `nitro/vite` installs, so every other Vite build ignores them.
 */
export function sentryNitroVitePlugins(
  options?: SentryNitroVitePluginOptions & { sourcemaps?: Parameters<typeof resolveSourceMapsFeatures>[0] },
): VitePlugin[] {
  // TODO(v12): Add the source maps plugin with `sourcemaps.disable: true` too, like with the options that replace it.
  if (resolveSourceMapsFeatures(options?.sourcemaps).legacyDisable === true) {
    return [sentryNitroVitePlugin(options)];
  }
  return [sentryNitroVitePlugin(options), sentryNitroSourceMapsVitePlugin()];
}

/**
 * `nitro/vite` installs the `nitro` module of every Vite plugin. The other Sentry Vite plugins transform the code and
 * upload the source maps of every environment, including Nitro's, so the module only turns on the tracing channels
 * and registers the runtime plugin.
 */
function sentryNitroVitePlugin(options: SentryNitroVitePluginOptions = {}): VitePlugin & { nitro: SentryNitroModule } {
  return {
    name: 'sentry-nitro',
    nitro: createSentryNitroModule({ serverConfigFile: options.serverConfigFile }, { installedBy: 'vite' }),
  };
}

type NitroSourceMapConfig = {
  sourcemap?: unknown;
  rollupConfig?: { output?: { sourcemap?: unknown } };
  rolldownConfig?: { output?: { sourcemap?: unknown } };
};

type NitroWithSourceMapOptions = {
  options: {
    sourcemap?: unknown;
    experimental: { sourcemapMinify?: false };
    // c12 keeps each config source that Nitro merged: the `nitro()` options, `nitro.config.ts`, presets and more.
    // It is internal until Nitro exposes the layers: https://github.com/nitrojs/nitro/issues/4771
    _c12?: { layers?: { config?: NitroSourceMapConfig | null }[] };
  };
};

/**
 * Lets Vite's `build.sourcemap` control the source maps of Nitro's environments, so the Vite plugin turns on hidden
 * source maps there and uploads them like for every other environment.
 *
 * `nitro/vite` sets the `build.sourcemap` of its environments to Nitro's `sourcemap` option, `false` by default,
 * which overrides Vite's `build.sourcemap`. Unless a Nitro config source sets it, the option is unset, so the
 * environments inherit Vite's setting.
 *
 * When a Nitro config source does set it, Nitro removes `sourcesContent` from the source maps, and `mappings` from
 * maps with only `node_modules` sources, unless `experimental.sourcemapMinify` is `false`.
 */
function sentryNitroSourceMapsVitePlugin(): VitePlugin & {
  nitro: { name: string; setup: (nitro: NitroWithSourceMapOptions) => void };
} {
  return {
    name: 'sentry-nitro-source-maps',
    apply: 'build',
    nitro: {
      name: 'sentry-source-maps',
      setup(nitro) {
        nitro.options.experimental.sourcemapMinify = false;

        const layers = nitro.options._c12?.layers;
        // Without the config sources, Sentry cannot tell whether the user set Nitro's `sourcemap`.
        if (layers && !layers.some(layer => hasNitroSourceMapSetting(layer.config))) {
          nitro.options.sourcemap = undefined;
        }
      },
    },
  };
}

function hasNitroSourceMapSetting(config: NitroSourceMapConfig | null | undefined): boolean {
  return [config?.sourcemap, config?.rollupConfig?.output?.sourcemap, config?.rolldownConfig?.output?.sourcemap].some(
    setting => setting !== undefined,
  );
}
