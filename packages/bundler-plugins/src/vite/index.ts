import type { ExcludeTracingOptions } from '@sentry/core';
import { resolveExcludeTracing } from '@sentry/core';
import type { InternalOptions, Options } from '../core';
import { _createRollupPluginInternals } from '../rollup';
import { createRequire } from 'node:module';
import * as path from 'node:path';

interface SentryVitePlugin {
  name: string;
  enforce: 'pre' | 'post';
  /** Set on the plugin named `sentry-vite-plugin`. */
  api?: SentryVitePluginApi;
  [hook: string]: unknown;
}

type ViteOptions<T extends Options | InternalOptions> = Omit<T, 'bundleSizeOptimizations'> & {
  bundleSizeOptimizations?: Omit<NonNullable<Options['bundleSizeOptimizations']>, 'excludeTracing'> & {
    /**
     * Exclude the tracing code of the Sentry SDK from the bundle.
     *
     * Pass an object to exclude it only from the client or only from the server build, for example `{ client: true }`.
     *
     * **Notice:** Do not enable this for a build that uses any performance monitoring-related SDK features.
     *
     * @default false
     */
    excludeTracing?: boolean | ExcludeTracingOptions;
  };
};

export type SentryVitePluginOptions = ViteOptions<Options>;

/** @internal For Sentry SDK packages only. See `InternalOptions`. */
export type SentryVitePluginInternalOptions = ViteOptions<InternalOptions>;

function getViteMajorVersion(): string | undefined {
  // `vite` is no dependency of this package, so with isolated installs only the project can resolve the app's Vite.
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore - Rollup already transpiles this for us
  const requireFrom = [path.join(process.cwd(), 'package.json'), import.meta.url];

  for (const from of requireFrom) {
    try {
      const vite = createRequire(from)('vite/package.json') as { version?: string };
      return vite.version?.split('.')[0];
    } catch {
      // try the next location
    }
  }

  return undefined;
}

/** The parts of a Vite environment that a `skipEnvironment` predicate can read. */
export type SentryVitePluginEnvironment = {
  name: string;
  config: { consumer?: string; environments: Record<string, unknown>; build: { outDir: string } };
};

/**
 * The `api` of the plugin named `sentry-vite-plugin`, for other Vite plugins that know about environments whose
 * output is not a build output of its own, such as the services that Nitro bundles again.
 *
 * Another plugin can find it in `config.plugins` in its `configResolved` hook:
 *
 * ```js
 * configResolved(config) {
 *   for (const plugin of config.plugins) {
 *     if (plugin.name === 'sentry-vite-plugin') {
 *       plugin.api?.skipEnvironment?.(environment => environment.name === 'intermediate');
 *     }
 *   }
 * }
 * ```
 */
export interface SentryVitePluginApi {
  /**
   * Turns off debug ID injection and the source map upload in the environments that `predicate` matches. Code
   * transforms, such as component annotations, still run there.
   *
   * Vite decides which plugins run in an environment after every `configResolved` hook, so calls up to then apply.
   * Vite before 6 has no environments and ignores it.
   */
  skipEnvironment(predicate: (environment: SentryVitePluginEnvironment) => boolean): void;
}

export const sentryVitePlugin = (options: SentryVitePluginInternalOptions = {}): SentryVitePlugin[] => {
  const { client, server } = resolveExcludeTracing(options.bundleSizeOptimizations?.excludeTracing);
  const excludeFromAll = client && server;

  const { main, transform, post, moduleVersions } = _createRollupPluginInternals(
    { ...options, bundleSizeOptimizations: { ...options.bundleSizeOptimizations, excludeTracing: excludeFromAll } },
    'vite',
    getViteMajorVersion(),
    {
      client: client && !excludeFromAll ? { __SENTRY_TRACING__: false } : {},
      server: server && !excludeFromAll ? { __SENTRY_TRACING__: false } : {},
    },
  );

  const skippedEnvironments: Array<(environment: SentryVitePluginEnvironment) => boolean> = [];
  const api: SentryVitePluginApi = {
    skipEnvironment(predicate) {
      skippedEnvironments.push(predicate);
    },
  };
  const applyToEnvironment = (environment: SentryVitePluginEnvironment): boolean =>
    !skippedEnvironments.some(predicate => predicate(environment));

  const plugins: SentryVitePlugin[] = [{ enforce: 'pre', ...main, api, applyToEnvironment }];

  if (transform) {
    plugins.push({ enforce: 'pre', ...transform });
  }

  if (moduleVersions) {
    plugins.push({ enforce: 'pre', ...moduleVersions });
  }

  if (post) {
    plugins.push({ enforce: 'post', ...post, applyToEnvironment });
  }

  return plugins;
};
