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
   * @ignore This is for internal use only by SDKs that ship `@sentry/server-utils` as part of their own build
   */
  runtimeEntry?: { import: string; require: string };

  /**
   * Automatic instrumentation of server-side dependencies at build time.
   *
   * Set to `false` to turn it off.
   *
   * @default true
   */
  buildTimeInstrumentation?: boolean;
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
