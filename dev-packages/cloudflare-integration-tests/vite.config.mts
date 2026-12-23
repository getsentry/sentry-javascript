import { existsSync, globSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defineConfig } from 'vitest/config';
import baseConfig from '../../vite/vite.config';

// Suites on `@cloudflare/vite-plugin` v1 with their own `vite.config.mts`.
const V1_SUITES = './suites/vite-plugin-v1/**/test.ts';

// These suites need `ctx.tracing.getActiveSpan()` or the `/cdn-cgi/local` routes, which the oldest `workerd` and wrangler
// do not have. `startSpan` expects the headers of `vite preview`.
const CF_ONLY_SUITES = ['basic', 'email', 'integrations/http-server', 'public-api/startSpan', 'tracing/headers'].map(
  suite => `./suites/${suite}/test.ts`,
);

// A suite runs on wrangler too, when it has a `wrangler.jsonc` or needs no config of its own.
const wranglerSuites = globSync('./suites/**/test.ts', { cwd: import.meta.dirname }).filter(testFile => {
  const has = (name: string): boolean => existsSync(join(import.meta.dirname, dirname(testFile), name));
  return has('wrangler.jsonc') || !(has('cloudflare.config.ts') || has('vite.config.mts'));
});

export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    isolate: false,
    projects: [
      {
        extends: true,
        test: { name: 'cf', include: ['./suites/**/test.ts'], exclude: [V1_SUITES], provide: { setup: 'cf' } },
      },
      // The oldest wrangler and `@cloudflare/vite-plugin` that support the Vite version of this package.
      {
        extends: true,
        test: { name: 'wrangler', include: wranglerSuites, exclude: CF_ONLY_SUITES, provide: { setup: 'wrangler' } },
      },
    ],
    // Each test builds and starts its own Worker (cold workerd boot) and waits for envelopes to be
    // delivered — there is no internal runner timeout, so this ceiling covers cold-start + async work +
    // delivery. Cold-start is slow and highly variable on CI, so give it generous headroom to de-flake.
    testTimeout: 60_000,
    // Ensure we can see debug output when DEBUG=true
    ...(process.env.DEBUG
      ? {
          disableConsoleIntercept: true,
          silent: false,
        }
      : {}),
    // By default Vitest uses child processes to run tests but all our tests
    // already run in their own processes. We use threads instead because the
    // overhead is significantly less.
    pool: 'threads',
    maxWorkers: 4,
    sequence: {
      shuffle: true,
    },
    reporters: process.env.DEBUG
      ? ['default', { summary: false }]
      : process.env.GITHUB_ACTIONS
        ? ['dot', 'github-actions']
        : ['verbose'],
  },
});
