import { existsSync, globSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defineConfig } from 'vitest/config';
import baseConfig from '../../vite/vite.config';

// Suites with a `wrangler.jsonc` run on wrangler and `@cloudflare/vite-plugin` v1, all others on v2 of the plugin.
const wranglerSuites = globSync('./suites/**/test.ts', { cwd: import.meta.dirname }).filter(testFile =>
  existsSync(join(import.meta.dirname, dirname(testFile), 'wrangler.jsonc')),
);

export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    isolate: false,
    projects: [
      {
        extends: true,
        test: { name: 'cf', include: ['./suites/**/test.ts'], exclude: wranglerSuites, provide: { setup: 'cf' } },
      },
      { extends: true, test: { name: 'wrangler', include: wranglerSuites, provide: { setup: 'wrangler' } } },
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
