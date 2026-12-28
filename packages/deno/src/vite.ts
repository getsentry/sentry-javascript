import { createSentryBuildPluginManager } from '@sentry/bundler-plugins/core';
import { sentryVitePlugin as sentryViteBundlerPlugin } from '@sentry/bundler-plugins/vite';
import type { SentryVitePluginOptions as SentryVitePluginOptionsBase } from '@sentry/bundler-plugins/vite';
import { getNitroOptions, sentryNitroVitePlugins } from '@sentry/server-utils/nitro/vite';
import type { SentryNitroVitePluginOptions } from '@sentry/server-utils/nitro/vite';
import { sentryOrchestrionPlugin } from '@sentry/server-utils/orchestrion/vite';
import type { VitePlugin } from '@sentry/server-utils/orchestrion/vite';

export type SentryVitePluginOptions = SentryVitePluginOptionsBase & {
  /**
   * Automatic instrumentation of server-side dependencies at build time.
   *
   * Set to `false` to turn it off.
   *
   * @default true
   */
  buildTimeInstrumentation?: boolean;

  /**
   * Options for a Nitro app (`nitro/vite`). Other apps ignore them.
   */
  nitro?: SentryNitroVitePluginOptions;
};

/**
 * Vite plugin for apps that run on Deno (v2.9 and above). It uploads source maps, adds the build-time instrumentation
 * of server-side dependencies, and in a Nitro app (`nitro/vite`), sets up Sentry on the Nitro server, which then
 * imports `sentry.server.config.ts` with `init()` from `@sentry/deno`.
 *
 * `vite dev` runs the Nitro server on Node by default, where Sentry stays off. To use Sentry in development, set
 * `devServer: { runner: 'deno-process' }` in your Nitro config.
 *
 * @example
 * ```ts
 * // vite.config.ts, built with the `deno_server` preset
 * import { sentryVitePlugin } from '@sentry/deno/vite';
 * import { nitro } from 'nitro/vite';
 * export default { plugins: [nitro(), sentryVitePlugin({ org: '…', project: '…' })] };
 * ```
 */
export function sentryVitePlugin(options?: SentryVitePluginOptions): VitePlugin[] {
  const bundlerPlugins = sentryViteBundlerPlugin(options);
  return [
    ...bundlerPlugins,
    sentryOrchestrionPlugin(options),
    // Without a build plugin manager, the Nitro module leaves the server source maps and release alone, like
    // `disable: true` does for the client.
    ...sentryNitroVitePlugins(
      getNitroOptions(options),
      options?.disable ? undefined : createSentryBuildPluginManager,
      'deno',
    ),
  ];
}
