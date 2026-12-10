import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// The other tests check that the app with both setups captures each error and span once.
test.skip(process.env.E2E_SENTRY_SETUP !== 'both', 'Needs `sentryNitro()` and `sentryVitePlugin` in one build');

test('warns once that Sentry is set up twice, and that `sentryVitePlugin` sets it up', () => {
  // Written by `with-mock-sentry-sourcemaps-server` in `pnpm build:vite-both`.
  const buildOutput = ['.tmp_build_stdout', '.tmp_build_stderr'].map(file => readFileSync(file, 'utf8')).join('\n');

  expect(buildOutput.match(/Sentry is set up more than once in this Nitro app/g)).toHaveLength(1);
  expect(buildOutput).toContain(
    'Only `sentryVitePlugin` sets it up, with its own options; this instance does nothing. Remove `sentryNitro()` from `modules` in your Nitro config.',
  );
});
