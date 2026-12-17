import type { SentryEsbuildPluginOptions } from '@sentry/node/esbuild';
import { sentryEsbuildPlugin as sentryNodeEsbuildPlugin } from '@sentry/node/esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type { SentryEsbuildPluginOptions } from '@sentry/node/esbuild';

function getBuildDir(): string {
  let file: string;
  /*! rollup-include-cjs-only */
  file = __filename;
  /*! rollup-include-cjs-only-end */
  /*! rollup-include-esm-only */
  file = fileURLToPath(import.meta.url);
  /*! rollup-include-esm-only-end */
  return resolve(dirname(file), '../..');
}

/**
 * The `@sentry/node` esbuild plugin for AWS Lambda functions.
 *
 * `@sentry/server-utils` is part of this package's build and is not installed, so the plugin resolves the imports
 * that it injects into instrumented packages to the copy that the SDK uses.
 */
export function sentryEsbuildPlugin(options?: SentryEsbuildPluginOptions): ReturnType<typeof sentryNodeEsbuildPlugin> {
  const buildDir = getBuildDir();

  return sentryNodeEsbuildPlugin({
    ...options,
    runtimeEntry: {
      import: resolve(buildDir, 'esm/server-utils.js'),
      require: resolve(buildDir, 'cjs/server-utils.js'),
    },
  });
}
