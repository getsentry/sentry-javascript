import type { ExcludeTracingOptions } from '@sentry/core';
import { resolveExcludeTracing } from '@sentry/core';
import type { InternalOptions, Options } from '../core';
import { _createRollupPluginInternals } from '../rollup';
import { createRequire } from 'node:module';
import * as path from 'node:path';

interface SentryVitePlugin {
  name: string;
  enforce: 'pre' | 'post';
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

  const plugins: SentryVitePlugin[] = [{ enforce: 'pre', ...main }];

  if (transform) {
    plugins.push({ enforce: 'pre', ...transform });
  }

  if (moduleVersions) {
    plugins.push({ enforce: 'pre', ...moduleVersions });
  }

  if (post) {
    plugins.push({ enforce: 'post', ...post });
  }

  return plugins;
};
