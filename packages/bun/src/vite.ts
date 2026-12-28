import { createSentryBuildPluginManager } from '@sentry/bundler-plugins/core';
import { createTransformPlugin, createVoidMiddlewareRule } from '@sentry/bundler-plugins/rewriter';
import { sentryVitePlugin as sentryViteBundlerPlugin } from '@sentry/bundler-plugins/vite';
import type { SentryVitePluginOptions } from '@sentry/node/vite';
import { getNitroOptions, sentryNitroVitePlugins } from '@sentry/server-utils/nitro/vite';
import { sentryOrchestrionPlugin } from '@sentry/server-utils/orchestrion/vite';
import type { VitePlugin } from '@sentry/server-utils/orchestrion/vite';

export type { SentryVitePluginOptions };

/**
 * Vite plugin for apps that run on Bun. It uploads source maps, adds the build-time instrumentation of server-side
 * dependencies, and in a Nitro app (`nitro/vite`), sets up Sentry on the Nitro server, which then imports
 * `sentry.server.config.ts` with `init()` from `@sentry/bun`.
 *
 * `vite dev` runs the Nitro server on Node by default, where Sentry stays off. To use Sentry in development, set
 * `devServer: { runner: 'bun-process' }` in your Nitro config.
 *
 * @example
 * ```ts
 * // vite.config.ts
 * import { sentryVitePlugin } from '@sentry/bun/vite';
 * import { nitro } from 'nitro/vite';
 * export default { plugins: [nitro({ preset: 'bun' }), sentryVitePlugin({ org: '…', project: '…' })] };
 * ```
 */
export function sentryVitePlugin(options?: SentryVitePluginOptions): VitePlugin[] {
  const bundlerPlugins = sentryViteBundlerPlugin(options);
  return [
    ...bundlerPlugins,
    sentryOrchestrionPlugin(options),
    createTransformPlugin('vite', [createVoidMiddlewareRule('@sentry/bun')]) as VitePlugin,
    // Without a build plugin manager, the Nitro module leaves the server source maps and release alone, like
    // `disable: true` does for the client.
    ...sentryNitroVitePlugins(
      getNitroOptions(options),
      options?.disable ? undefined : createSentryBuildPluginManager,
      'bun',
    ),
  ];
}
