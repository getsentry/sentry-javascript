import { createSentryBuildPluginManager } from '@sentry/bundler-plugins/core';
import {
  createTransformPlugin,
  createVoidMiddlewareRule,
  createVoidPageTraceRule,
  createVoidRouterRule,
} from '@sentry/bundler-plugins/rewriter';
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
 * Vite plugin for server-side apps that run on Deno (v2.9 and above). It uploads source maps and adds tracing for
 * server-side dependencies.
 *
 * In a Nitro app (`nitro` >=3 <4) built with `nitro/vite`, it also sets up Sentry on the Nitro server. Call `init()`
 * from `@sentry/deno` in `sentry.server.config.ts` there. `vite dev` runs that server on Node by default, where
 * Sentry stays off. To use Sentry in development, set `devServer: { runner: 'deno-process' }` in your Nitro config.
 *
 * @example
 * ```ts
 * // vite.config.ts
 * import { sentryVitePlugin } from '@sentry/deno/vite';
 * export default { plugins: [sentryVitePlugin({ org: '…', project: '…' })] };
 * ```
 */
export function sentryVitePlugin(options?: SentryVitePluginOptions): VitePlugin[] {
  const bundlerPlugins = sentryViteBundlerPlugin(options);
  return [
    ...bundlerPlugins,
    sentryOrchestrionPlugin(options),
    createTransformPlugin('vite', [
      createVoidMiddlewareRule('@sentry/deno'),
      createVoidPageTraceRule('@sentry/deno'),
      createVoidRouterRule(),
    ]) as VitePlugin,
    // Without a build plugin manager, the Nitro module leaves the server source maps and release alone, like
    // `disable: true` does for the client.
    ...sentryNitroVitePlugins(
      getNitroOptions(options),
      options?.disable ? undefined : createSentryBuildPluginManager,
      'deno',
    ),
  ];
}
