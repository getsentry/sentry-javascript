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
 * Uploads source maps and instruments supported Node.js libraries in the bundle when you build a Lambda function
 * with esbuild.
 *
 * @example
 * ```ts
 * import { sentryEsbuildPlugin } from '@sentry/aws-serverless/esbuild';
 * await esbuild.build({ plugins: [sentryEsbuildPlugin({ org: '…', project: '…' })] });
 * ```
 */
export function sentryEsbuildPlugin(options?: SentryEsbuildPluginOptions): ReturnType<typeof sentryNodeEsbuildPlugin> {
  // A plain re-export of the `@sentry/node` plugin is not enough. The plugin injects
  // `import '@sentry/server-utils'` into each instrumented package, and esbuild resolves that import from the
  // app. `@sentry/server-utils` is part of this package's build and is not installed, so the build fails with
  // `Could not resolve "@sentry/server-utils"`. `runtimeEntry` points the import at our copy, which is also the
  // copy that the SDK uses at runtime.
  const buildDir = getBuildDir();

  return sentryNodeEsbuildPlugin({
    ...options,
    runtimeEntry: {
      import: resolve(buildDir, 'esm/server-utils.js'),
      require: resolve(buildDir, 'cjs/server-utils.js'),
    },
  });
}
