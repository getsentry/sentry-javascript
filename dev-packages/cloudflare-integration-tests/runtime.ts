import { parseSemver } from '@sentry/core';
import { realpathSync } from 'fs';
import { createRequire } from 'module';
import { join } from 'path';

// `vite preview` runs the workerd that the miniflare of `@cloudflare/vite-plugin` depends on. The plugin does not
// export its `package.json`, so `require.resolve` cannot find its folder.
const vitePluginRequire = createRequire(
  realpathSync(join(__dirname, 'node_modules', '@cloudflare', 'vite-plugin', 'package.json')),
);
const miniflareRequire = createRequire(vitePluginRequire.resolve('miniflare/package.json'));
const WORKERD_VERSION = parseSemver((miniflareRequire('workerd/package.json') as { version: string }).version);

export type Requirements = {
  /** Lowest workerd version that runs the tests, for example `1.20261009.1`. */
  minWorkerd?: string;
};

/**
 * Whether the workerd that runs the Worker of a suite with a `cloudflare.config.ts` meets the requirements of the
 * tests, for use in `it.runIf` and `it.skipIf`. The pinned `@cloudflare/vite-plugin` of the required CI job runs an
 * older workerd than the latest one of the optional CI job. A suite that runs on `wrangler dev` has another workerd.
 */
export function supports({ minWorkerd }: Requirements): boolean {
  if (!minWorkerd) {
    return true;
  }

  const required = parseSemver(minWorkerd);
  const difference =
    (WORKERD_VERSION.major || 0) - (required.major || 0) ||
    (WORKERD_VERSION.minor || 0) - (required.minor || 0) ||
    (WORKERD_VERSION.patch || 0) - (required.patch || 0);

  return difference >= 0;
}
