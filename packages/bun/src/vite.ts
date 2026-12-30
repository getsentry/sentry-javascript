import { createSentryBuildPluginManager } from '@sentry/bundler-plugins/core';
import {
  createTransformPlugin,
  createVoidMiddlewareRule,
  createVoidPageTraceRule,
  createVoidRouterRule,
} from '@sentry/bundler-plugins/rewriter';
import { sentryVitePlugin as sentryViteBundlerPlugin } from '@sentry/bundler-plugins/vite';
import type { SentryVitePluginOptions } from '@sentry/node/vite';
import { getNitroOptions, sentryNitroVitePlugins } from '@sentry/server-utils/nitro/vite';
import { sentryOrchestrionPlugin } from '@sentry/server-utils/orchestrion/vite';
import type { VitePlugin } from '@sentry/server-utils/orchestrion/vite';

export type { SentryVitePluginOptions };

/**
 * Vite plugin for server-side apps that run on Bun. It uploads source maps and adds tracing for server-side
 * dependencies.
 *
 * In a Nitro app (`nitro` >=3 <4) built with `nitro/vite`, it also sets up Sentry on the Nitro server. Call `init()`
 * from `@sentry/bun` in `sentry.server.config.ts` there. `vite dev` runs that server on Node by default, where
 * Sentry stays off. To use Sentry in development, set `devServer: { runner: 'bun-process' }` in your Nitro config.
 *
 * @example
 * ```ts
 * // vite.config.ts
 * import { sentryVitePlugin } from '@sentry/bun/vite';
 * export default { plugins: [sentryVitePlugin({ org: '…', project: '…' })] };
 * ```
 */
export function sentryVitePlugin(options?: SentryVitePluginOptions): VitePlugin[] {
  const bundlerPlugins = sentryViteBundlerPlugin(options);
  return [
    ...bundlerPlugins,
    sentryOrchestrionPlugin(options),
    createTransformPlugin('vite', [
      createVoidMiddlewareRule('@sentry/bun'),
      createVoidPageTraceRule('@sentry/bun'),
      createVoidRouterRule(),
    ]) as VitePlugin,
    // Without a build plugin manager, the Nitro module leaves the server source maps and release alone, like
    // `disable: true` does for the client.
    ...sentryNitroVitePlugins(
      getNitroOptions(options),
      options?.disable ? undefined : createSentryBuildPluginManager,
      'bun',
    ),
  ];
}
