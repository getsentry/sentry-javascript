import { warnOnIgnoredAutoInstrumentOption } from '@sentry/bundler-plugins/core';
import { isThenable, warnOnConflictingSourceMapOptions, warnOnRemovedBuildOptions } from '@sentry/core';
import { showCodingAgentBuildHint } from '../agentBuildHint';
import { getBuildLogger } from '../buildLogger';
import type { ExportedNextConfig as NextConfig, NextConfigFunction, SentryBuildOptions } from '../types';
import { DEFAULT_SERVER_EXTERNAL_PACKAGES } from './constants';
import { getFinalConfigObject } from './getFinalConfigObject';

export { DEFAULT_SERVER_EXTERNAL_PACKAGES };

const DEPRECATED_AUTO_INSTRUMENT_OPTIONS = [
  ['autoInstrumentServerFunctions', 'serverFunctions'],
  ['autoInstrumentMiddleware', 'middleware'],
  ['autoInstrumentAppDirectory', 'appDirectory'],
] as const;

let warnedAboutTreeshake = false;

/**
 * Wraps a user's Next.js config and applies Sentry build-time behavior (instrumentation + sourcemap upload).
 *
 * Supports both object and function Next.js configs.
 *
 * @param nextConfig - The user's exported Next.js config
 * @param sentryBuildOptions - Options to configure Sentry's build-time behavior
 * @returns The wrapped Next.js config (same shape as the input)
 */
export function withSentryConfig<C>(nextConfig?: C, sentryBuildOptions: SentryBuildOptions = {}): C {
  void showCodingAgentBuildHint(process.cwd());

  const logWarning = (message: string): void => getBuildLogger(sentryBuildOptions.silent).warn(message);
  warnOnRemovedBuildOptions(sentryBuildOptions, ['unstable_sentryWebpackPluginOptions'], logWarning);
  warnOnRemovedBuildOptions(sentryBuildOptions.webpack, ['unstable_sentryWebpackPluginOptions'], logWarning);
  // The bundler plugin does not get `sourcemaps.delete` or the user's `deleteSourcemapsAfterUpload`.
  warnOnConflictingSourceMapOptions(sentryBuildOptions.sourcemaps, logWarning);
  // TODO(v12): remove along with the deprecated options
  if (sentryBuildOptions.autoInstrument !== undefined) {
    for (const [deprecatedOption, target] of DEPRECATED_AUTO_INSTRUMENT_OPTIONS) {
      // oxlint-disable-next-line typescript/no-deprecated
      if (sentryBuildOptions.webpack?.[deprecatedOption] !== undefined) {
        warnOnIgnoredAutoInstrumentOption(`webpack.${deprecatedOption}`, `autoInstrument.${target}`, message =>
          logWarning(`[@sentry/nextjs] ${message}`),
        );
      }
    }
  }

  // TODO(v12): remove along with the deprecated option
  // oxlint-disable-next-line typescript/no-deprecated
  if (sentryBuildOptions.webpack?.treeshake !== undefined && !warnedAboutTreeshake) {
    warnedAboutTreeshake = true;
    logWarning(
      '[@sentry/nextjs] `webpack.treeshake` is deprecated and will be removed in the next major version. Use `bundleSizeOptimizations` instead.',
    );
  }

  const castNextConfig = (nextConfig as NextConfig) || {};
  if (typeof castNextConfig === 'function') {
    return function (this: unknown, ...webpackConfigFunctionArgs: unknown[]): ReturnType<NextConfigFunction> {
      const maybePromiseNextConfig: ReturnType<typeof castNextConfig> = castNextConfig.apply(
        this,
        webpackConfigFunctionArgs,
      );

      if (isThenable(maybePromiseNextConfig)) {
        return maybePromiseNextConfig.then(promiseResultNextConfig => {
          return getFinalConfigObject(promiseResultNextConfig, sentryBuildOptions);
        });
      }

      return getFinalConfigObject(maybePromiseNextConfig, sentryBuildOptions);
    } as C;
  } else {
    return getFinalConfigObject(castNextConfig, sentryBuildOptions) as C;
  }
}
