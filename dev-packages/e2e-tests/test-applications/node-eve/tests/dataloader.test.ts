import { expect, test } from '@playwright/test';
import { collectStreamedSpans, getSpanOp } from '@sentry-internal/test-utils';
import { IS_EVE_0X, runAgentTurn } from './utils';

const APP = 'node-eve';
const useOrchestrion = process.env.USE_ORCHESTRION === '1';

const isDataloaderSpan = (span: { attributes?: Record<string, { value?: unknown }> }): boolean =>
  getSpanOp(span) === 'cache.get' && span.attributes?.['sentry.origin']?.value === 'auto.db.dataloader';

/**
 * `Sentry.init()` registers a module hook that instruments `dataloader` when Node loads it.
 * Whether a span is captured depends on how the app loads `dataloader`:
 *
 * - `USE_ORCHESTRION=1` (dev and production): the app starts with `--import=@sentry/node/import` and keeps
 *   `dataloader` external (see `agent/agent.ts`), so it is instrumented.
 * - `eve dev`: eve loads `dataloader` from `node_modules` after `Sentry.init()`, so it is instrumented.
 * - `eve dev` on eve 0.x: the tool runs with a copy of `dataloader` that the hook never sees, so it is not.
 * - `eve start`: `eve build` inlines `dataloader` into the server bundle, so the hook never sees it.
 */
const expectDataloaderSpan = useOrchestrion || (process.env.TEST_ENV === 'development' && !IS_EVE_0X);

test('captures orchestrion-instrumented dataloader spans', async ({ baseURL }) => {
  test.fail(!expectDataloaderSpan, 'dataloader is not instrumented in this setup');

  // Without an expected dataloader span, wait for the tool span instead so the assertions fail fast.
  const spansPromise = collectStreamedSpans(APP, spansOfTrace =>
    expectDataloaderSpan
      ? spansOfTrace.some(isDataloaderSpan)
      : spansOfTrace.some(span => getSpanOp(span) === 'gen_ai.execute_tool'),
  );

  await runAgentTurn(baseURL!, 'Count items: apple, banana, cherry');

  const spans = await spansPromise;
  const dataloaderSpan = spans.find(isDataloaderSpan);

  expect(dataloaderSpan?.attributes?.['sentry.op']?.value).toBe('cache.get');
  expect(dataloaderSpan?.attributes?.['sentry.origin']?.value).toBe('auto.db.dataloader');
});
