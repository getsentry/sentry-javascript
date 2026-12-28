import type { ChannelInjectionOptions } from '@sentry/core';
import { sentryEsbuildPlugin as sentryEsbuildBundlerPlugin } from '@sentry/bundler-plugins/esbuild';
import type { SentryEsbuildPluginOptions as SentryEsbuildPluginOptionsBase } from '@sentry/bundler-plugins/esbuild';
import type { InstrumentationConfig } from '@sentry/server-utils';
import { sentryOrchestrionPlugin } from '@sentry/server-utils/orchestrion/esbuild';
import type { EsbuildPlugin } from '@sentry/server-utils/orchestrion/esbuild';

export type SentryEsbuildPluginOptions = SentryEsbuildPluginOptionsBase & {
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
};

/**
 * esbuild plugin that bundles the Sentry esbuild bundler plugin (source maps,
 * release injection, …) together with the code transformer
 * (build-time `diagnostics_channel` instrumentation for Node libraries).
 *
 * It is a drop-in replacement for `@sentry/bundler-plugins/esbuild` and accepts
 * the same options.
 * @example
 * ```ts
 * // build.mjs
 * import { sentryEsbuildPlugin } from '@sentry/node/esbuild';
 * await esbuild.build({ plugins: [sentryEsbuildPlugin({ org: '…', project: '…' })] });
 * ```
 */
export function sentryEsbuildPlugin(options?: SentryEsbuildPluginOptions): EsbuildPlugin {
  const bundlerPlugin = sentryEsbuildBundlerPlugin(options) as EsbuildPlugin;
  const orchestrionPlugin = sentryOrchestrionPlugin(options);

  return {
    name: 'sentry-node-esbuild',
    async setup(build): Promise<void> {
      await bundlerPlugin.setup(build);
      await orchestrionPlugin.setup(build);
    },
  };
}
