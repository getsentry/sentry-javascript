import type { InternalOptions } from '../core';
import { _createRollupPluginInternals } from '../rollup';
import { createRequire } from 'node:module';
import * as path from 'node:path';

interface SentryVitePlugin {
  name: string;
  enforce: 'pre' | 'post';
  [hook: string]: unknown;
}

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

export const sentryVitePlugin = (options?: InternalOptions): SentryVitePlugin[] => {
  const { main, transform, post, moduleVersions } = _createRollupPluginInternals(
    options,
    'vite',
    getViteMajorVersion(),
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

export type { Options as SentryVitePluginOptions, InternalOptions as SentryVitePluginInternalOptions } from '../core';
