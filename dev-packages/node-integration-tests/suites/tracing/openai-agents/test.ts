import type { SerializedStreamedSpan } from '@sentry/core';
import {
  GEN_AI_AGENT_NAME,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PIPELINE_NAME,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../utils';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

/** The names and statuses of the gen_ai spans below the span called `name`, indented by depth. */
function getAgentTree(spans: SerializedStreamedSpan[], name: string): string[] {
  const collect = (parentId: string | undefined, indent: string): string[] =>
    spans
      .filter(span => span.parent_span_id === parentId)
      .filter(span => `${span.attributes[SENTRY_OP]?.value}`.startsWith('gen_ai.'))
      .sort((a, b) => a.start_timestamp - b.start_timestamp)
      .flatMap(span => [`${indent}${span.name}: ${span.status}`, ...collect(span.span_id, `${indent}  `)]);

  return collect(spans.find(span => span.name === name)?.span_id, '');
}

// `@openai/agents` 0.25 uses `openai` 7, which requires Node.js 22.
describe.runIf(supports({ min: 22 })).each(['0.5.0', '0.25.0'])('OpenAI Agents integration (%s)', version => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('nests the model calls of a run in the span of the agent that made them', async () => {
        const runner = createRunner();
        const spansPromise = runner.collectStreamedSpansUntilSegment('main');
        await runner.start().completed();
        const spans = await spansPromise;

        for (const name of ['run', 'stream']) {
          expect(getAgentTree(spans, name)).toEqual([
            'invoke_agent Support: ok',
            '  chat gpt-4.1-mini: ok',
            '  invoke_agent Returns: ok',
            '    chat gpt-4.1-mini: ok',
          ]);
        }
        expect(getAgentTree(spans, 'failure')).toEqual([
          'invoke_agent Support: error',
          '  chat gpt-4.1-mini: ok',
          '  invoke_agent Broken: error',
          '    chat error-model: error',
        ]);
        expect(getAgentTree(spans, 'timeout')).toEqual(['invoke_agent Slow: error', '  chat hanging-model: error']);

        const support = spans.find(span => span.name === 'invoke_agent Support');
        expect(support!.attributes).toMatchObject({
          [SENTRY_OP]: { value: GEN_AI_INVOKE_AGENT },
          [SENTRY_ORIGIN]: { value: 'auto.ai.openai_agents' },
          [GEN_AI_OPERATION_NAME]: { value: 'invoke_agent' },
          [GEN_AI_AGENT_NAME]: { value: 'Support' },
          [GEN_AI_PIPELINE_NAME]: { value: 'Customer service' },
        });
      });
    },
    { additionalDependencies: { '@openai/agents': version } },
  );
});
