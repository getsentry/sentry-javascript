import type { ChannelInjectionOptions } from '@sentry/core';
import { createSentryBuildPluginManager } from '@sentry/bundler-plugins/core';
import { createTransformPlugin, createVoidMiddlewareRule } from '@sentry/bundler-plugins/rewriter';
import { sentryVitePlugin as sentryViteBundlerPlugin } from '@sentry/bundler-plugins/vite';
import type { SentryVitePluginOptions as SentryVitePluginOptionsBase } from '@sentry/bundler-plugins/vite';
import type { InstrumentationConfig } from '@sentry/server-utils';
import { sentryOrchestrionPlugin } from '@sentry/server-utils/orchestrion/vite';
import type { VitePlugin } from '@sentry/server-utils/orchestrion/vite';
import { sentryNitroVitePlugins } from '@sentry/server-utils/nitro/vite';
import type { SentryNitroOptions } from '@sentry/server-utils/nitro';
import type { SentryNitroVitePluginOptions } from '@sentry/server-utils/nitro/vite';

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
   * `exclude` is an escape hatch. Use it with great caution, only when instrumenting a library breaks
   * your app and nothing else works. Do not use it to improve performance. The libraries of the
   * integrations you name are not instrumented at build time.
   *
   * An excluded library can still be instrumented at runtime, for example when your bundler leaves it
   * external. To leave it out in both cases, also set `exclude` in `enableRuntimeChannelInjection` in
   * `Sentry.init()`.
   *
   * @default true
   */
  buildTimeInstrumentation?: boolean | ChannelInjectionOptions;

  /**
   * Options for a Nitro app (`nitro/vite`). Other apps ignore them.
   */
  nitro?: SentryNitroVitePluginOptions;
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
    createTransformPlugin('vite', [createVoidMiddlewareRule('@sentry/node')]) as VitePlugin,
    // Without a build plugin manager, the Nitro module leaves the server source maps and release alone, like
    // `disable: true` does for the client.
    ...sentryNitroVitePlugins(getNitroOptions(options), options?.disable ? undefined : createSentryBuildPluginManager),
  ];
}

function getNitroOptions(options: SentryVitePluginOptions = {}): SentryNitroOptions {
  const { org, project, authToken, url, headers, telemetry, silent, errorHandler, debug, release, sourcemaps } =
    options;
  return {
    org,
    project,
    authToken,
    sentryUrl: url,
    headers,
    telemetry,
    silent,
    errorHandler,
    debug,
    // The Nitro module passes both to the build plugin manager, which takes the bundler plugins' types.
    release: release as SentryNitroOptions['release'],
    sourcemaps: sourcemaps as SentryNitroOptions['sourcemaps'],
    serverConfigFile: options.nitro?.serverConfigFile,
  };
}
