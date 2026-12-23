import type { ErrorEvent, SerializedStreamedSpan } from '@sentry/core';
import {
  ERROR_TYPE,
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PIPELINE_NAME,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_DESCRIPTION,
  GEN_AI_TOOL_NAME,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../utils';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

/** The names and statuses of the spans below the span called `name` without HTTP requests, indented by depth. */
function getAgentTree(spans: SerializedStreamedSpan[], name: string): string[] {
  const collect = (parentId: string | undefined, indent: string): string[] =>
    spans
      .filter(span => span.parent_span_id === parentId)
      .filter(span => span.attributes[SENTRY_OP]?.value !== 'http.client')
      .sort((a, b) => a.start_timestamp - b.start_timestamp)
      .flatMap(span => [`${indent}${span.name}: ${span.status}`, ...collect(span.span_id, `${indent}  `)]);

  return collect(spans.find(span => span.name === name)?.span_id, '');
}

/** The conversation ids of the gen_ai spans in the span called `name`. */
function getConversationIds(spans: SerializedStreamedSpan[], name: string): unknown[] {
  const collect = (parentId: string | undefined): SerializedStreamedSpan[] =>
    spans.filter(span => span.parent_span_id === parentId).flatMap(span => [span, ...collect(span.span_id)]);

  const genAiSpans = collect(spans.find(span => span.name === name)?.span_id).filter(span =>
    `${span.attributes[SENTRY_OP]?.value}`.startsWith('gen_ai.'),
  );
  return [...new Set(genAiSpans.map(span => span.attributes[GEN_AI_CONVERSATION_ID]?.value))];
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
      test('nests model and tool calls in the span of the agent that made them', async () => {
        const runner = createRunner();
        const spansPromise = runner.collectStreamedSpansUntilSegment('main');
        let toolError: ErrorEvent | undefined;
        await runner
          .expect({
            event: event => {
              toolError = event;
              expect(event.exception?.values?.[0]).toMatchObject({
                type: 'TypeError',
                value: 'No customer for Order 42',
                mechanism: { type: 'auto.ai.openai_agents', handled: true },
              });
            },
          })
          .start()
          .completed();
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

        expect(getConversationIds(spans, 'run')).toEqual(['group-of-runner']);
        expect(getConversationIds(spans, 'stream')).toEqual(['conversation-of-run']);
        expect(getConversationIds(spans, 'resumed')).toEqual(['conversation-of-run']);
        expect(getConversationIds(spans, 'tools')).toEqual(['set-by-app']);

        const support = spans.find(span => span.name === 'invoke_agent Support');
        expect(support!.attributes).toMatchObject({
          [SENTRY_OP]: { value: GEN_AI_INVOKE_AGENT },
          [SENTRY_ORIGIN]: { value: 'auto.ai.openai_agents' },
          [GEN_AI_OPERATION_NAME]: { value: 'invoke_agent' },
          [GEN_AI_AGENT_NAME]: { value: 'Support' },
          [GEN_AI_PIPELINE_NAME]: { value: 'Customer service' },
        });

        expect(getAgentTree(spans, 'tools')).toEqual([
          'invoke_agent Shop: ok',
          '  chat gpt-4.1-mini: ok',
          '  execute_tool find_order: ok',
          '    SELECT order: ok',
          '  execute_tool ask_returns: ok',
          '    invoke_agent Returns: ok',
          '      chat gpt-4.1-mini: ok',
          '  chat gpt-4.1-mini: ok',
        ]);

        expect(getAgentTree(spans, 'fatal-tool')).toEqual([
          'invoke_agent Shop: error',
          '  chat gpt-4.1-mini: ok',
          '  execute_tool cancel_order: error',
        ]);
        expect(getAgentTree(spans, 'slow-tool')).toEqual([
          'invoke_agent Shop: ok',
          '  chat gpt-4.1-mini: ok',
          '  execute_tool find_invoice: error',
          '  chat gpt-4.1-mini: ok',
        ]);
        expect(getAgentTree(spans, 'failed-tool')).toEqual([
          'invoke_agent Shop: ok',
          '  chat gpt-4.1-mini: ok',
          '  execute_tool find_customer: error',
          '  chat gpt-4.1-mini: ok',
        ]);
        const failedTool = spans.find(span => span.name === 'execute_tool find_customer');
        expect(failedTool!.attributes[ERROR_TYPE]?.value).toBe('TypeError');
        expect(toolError!.contexts?.trace?.span_id).toBe(failedTool!.span_id);

        const tool = spans.find(span => span.name === 'execute_tool find_order');
        expect(tool!.attributes).toMatchObject({
          [SENTRY_OP]: { value: GEN_AI_EXECUTE_TOOL },
          [SENTRY_ORIGIN]: { value: 'auto.ai.openai_agents' },
          [GEN_AI_OPERATION_NAME]: { value: 'execute_tool' },
          [GEN_AI_TOOL_NAME]: { value: 'find_order' },
          [GEN_AI_TOOL_DESCRIPTION]: { value: 'Finds an order.' },
          'gen_ai.tool.call.id': { value: 'call_find_order' },
          [GEN_AI_TOOL_CALL_ARGUMENTS]: { value: '{"input":"Order 42"}' },
          [GEN_AI_TOOL_CALL_RESULT]: { value: '{"paid":"Order 42"}' },
        });
      });
    },
    { additionalDependencies: { '@openai/agents': version } },
  );

  createEsmAndCjsTests(
    __dirname,
    'scenario.mjs',
    'instrument-without-content.mjs',
    (createRunner, test) => {
      test('does not send tool arguments, results and errors when `dataCollection.genAI` is off', async () => {
        const runner = createRunner();
        const spansPromise = runner.collectStreamedSpansUntilSegment('main');
        await runner.start().completed();
        // Without the HTTP spans of the mock API, which record the bodies it receives.
        const spans = (await spansPromise).filter(span => `${span.attributes[SENTRY_OP]?.value}`.startsWith('gen_ai.'));

        expect(spans.some(span => span.name === 'execute_tool cancel_order')).toBe(true);
        // It is in the arguments of all tools, the result of `find_order` and the errors of failed tools.
        expect(JSON.stringify(spans)).not.toContain('Order 42');
      });
    },
    { additionalDependencies: { '@openai/agents': version } },
  );
});
