import { afterAll, describe, test } from 'vitest';
import { supports } from '../../../utils';
import { cleanupChildProcesses, createRunner } from '../../../utils/runner';

afterAll(() => {
  cleanupChildProcesses();
});

// The scenarios assert which packages the runtime hook transformed. `bun-integration-tests` has its own test,
// because `@sentry/node` has no runtime hook on Bun.
describe.runIf(supports({ runtimes: ['node', 'deno'] }))('packages the runtime hook leaves out', () => {
  test('leaves out only excluded packages, and warns when their integration is added later', async () => {
    await createRunner(__dirname, 'scenario-exclude.mjs').ensureNoErrorOutput().start().completed();
  });

  test('leaves out tracing-only packages without tracing, unless their integration is passed to init()', async () => {
    await createRunner(__dirname, 'scenario-tracing-off.mjs').ensureNoErrorOutput().start().completed();
  });

  test('keeps tracing-only packages without tracing if `includeTracingOnly` is set', async () => {
    await createRunner(__dirname, 'scenario-include-tracing-only.mjs').ensureNoErrorOutput().start().completed();
  });
});
