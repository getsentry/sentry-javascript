import { sentryVitePlugin as sentryViteBundlerPlugin } from '@sentry/bundler-plugins/vite';
import type { SentryVitePluginOptions as SentryVitePluginOptionsBase } from '@sentry/bundler-plugins/vite';
import type { InstrumentationConfig } from '@sentry/server-utils';
import { createSentryNitroModule } from '@sentry/server-utils/nitro';
import type { SentryNitroModule, SentryNitroOptions } from '@sentry/server-utils/nitro';
import { sentryOrchestrionPlugin } from '@sentry/server-utils/orchestrion/vite';
import type { VitePlugin } from '@sentry/server-utils/orchestrion/vite';

export type SentryVitePluginOptions = SentryVitePluginOptionsBase & {
  /**
   * @ignore This is for internal use only when this plugin is consumed by a framework SDK
   */
  instrumentations?: InstrumentationConfig[];

  /**
   * Automatic instrumentation of server-side dependencies at build time.
   *
   * Set to `false` to turn it off.
   *
   * @default true
   */
  buildTimeInstrumentation?: boolean;

  /**
   * In a Nitro app (`nitro/vite`), the file that calls `Sentry.init()` on the server, relative to Nitro's root
   * directory. Set to `false` to import nothing, for example when `Sentry.init()` runs elsewhere.
   *
   * @default `sentry.server.config.{ts,js,mjs,cjs,mts,cts}` in Nitro's root directory, when it exists
   */
  serverConfigFile?: SentryNitroOptions['serverConfigFile'];
};

/**
 * Vite plugin that bundles the Sentry Vite bundler plugin (source maps, release
 * injection, bundle size optimizations, …) together with the code
 * transformer (build-time `diagnostics_channel` instrumentation for Node
 * libraries).
 *
 * It is a drop-in replacement for `@sentry/bundler-plugins/vite` and accepts the
 * same options.
 *
 * In a Nitro app (`nitro/vite`), it also sets up Sentry on the Nitro server, so the app needs no `sentryNitro()`
 * module in its Nitro config.
 *
 * @example
 * ```ts
 * // vite.config.ts
 * import { sentryVitePlugin } from '@sentry/node/vite';
 * export default { plugins: [sentryVitePlugin({ org: '…', project: '…' })] };
 * ```
 */
export function sentryVitePlugin(options?: SentryVitePluginOptions): VitePlugin[] {
  const bundlerPlugins = sentryViteBundlerPlugin(options);
  return [
    ...bundlerPlugins,
    sentryOrchestrionPlugin(options),
    sentryNitroVitePlugin(options),
    sentryNitroSourceMapsVitePlugin(),
  ];
}

/**
 * `nitro/vite` installs the `nitro` module of every Vite plugin. The Vite plugins above transform the code and upload
 * the source maps of every environment, including Nitro's, so the module only turns on the tracing channels and
 * registers the runtime plugin.
 */
function sentryNitroVitePlugin(options: SentryVitePluginOptions = {}): VitePlugin & { nitro: SentryNitroModule } {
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
