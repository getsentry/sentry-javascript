import { expect, test } from '@playwright/test';
import { collectStreamedSpans, getSpanOp } from '@sentry-internal/test-utils';
import { IS_EVE_0X, runAgentTurn } from './utils';

const APP = 'node-eve';
const useOrchestrion = process.env.USE_ORCHESTRION === '1';
// `eve dev` (>= 1.11) runs the tool from the module it loaded through Node's loader, after `Sentry.init()`
// registered the runtime hook, so dataloader is instrumented without the `--import` bootstrap.
const instrumentedWithoutImport = process.env.TEST_ENV === 'development' && !IS_EVE_0X;

const isDataloaderSpan = (span: { attributes?: Record<string, { value?: unknown }> }): boolean =>
  getSpanOp(span) === 'cache.get' && span.attributes?.['sentry.origin']?.value === 'auto.db.dataloader';

/**
 * `dataloader` is instrumented by Sentry via orchestrion (a module transform),
 * unlike the Vercel AI SDK which publishes to a native diagnostics channel.
 * Under eve's bundled server output the transform only runs when the Sentry
 * loader is registered at process start via
 * `NODE_OPTIONS=--import=@sentry/node/import` (the `node-eve (orchestrion)`
 * variant, `USE_ORCHESTRION=1`). Without that bootstrap no dataloader span is
 * captured in production, so this test is expected to fail there.
 */
test('captures orchestrion-instrumented dataloader spans (requires the --import bootstrap)', async ({ baseURL }) => {
  const expectSpan = useOrchestrion || instrumentedWithoutImport;
  test.fail(!expectSpan, 'orchestrion module instrumentation needs NODE_OPTIONS=--import=@sentry/node/import');

  // Accumulate the workflow trace's spans across envelopes. When the span is
  // expected we wait for it; otherwise it never arrives, so anchor on the
  // (always-present) tool-execution span and let the assertion below fail fast
  // rather than time out.
  const spansPromise = collectStreamedSpans(APP, spansOfTrace =>
    expectSpan
      ? spansOfTrace.some(isDataloaderSpan)
      : spansOfTrace.some(span => getSpanOp(span) === 'gen_ai.execute_tool'),
  );

  await runAgentTurn(baseURL!, 'Count items: apple, banana, cherry');

  const spans = await spansPromise;
  const dataloaderSpan = spans.find(isDataloaderSpan);

  expect(dataloaderSpan?.attributes?.['sentry.op']?.value).toBe('cache.get');
  expect(dataloaderSpan?.attributes?.['sentry.origin']?.value).toBe('auto.db.dataloader');
});
