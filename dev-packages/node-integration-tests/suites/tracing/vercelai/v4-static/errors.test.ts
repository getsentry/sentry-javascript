import type { Event } from '@sentry/node';
import { afterAll, describe, expect } from 'vitest';
import {
  ERROR_TYPE,
  GEN_AI_OPERATION_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_TOOL_NAME,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_TOOL_CALL_ID_ATTRIBUTE } from '../../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../../utils/runner';

const expectedOrigin = 'auto.ai.vercelai';

describe('Vercel AI integration (v4)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario-error-in-tool.mjs', 'instrument.mjs', (createRunner, test) => {
    test('captures error in tool', async () => {
      let transactionEvent: Event | undefined;
      let errorEvent: Event | undefined;

      await createRunner()
        // In orchestrion mode the tool error is captured mid-transaction, so the error and
        // transaction/span envelopes can arrive in either order — assert content, not wire order.
        .unordered()
        .expect({
          transaction: transaction => {
            transactionEvent = transaction;
          },
        })
        .expect({
          span: container => {
            expect(container.items).toHaveLength(3);
            const invokeAgentSpan = container.items.find(
              span => span.name === 'invoke_agent' && span.status === 'error',
            );
            expect(invokeAgentSpan!.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: expectedOrigin });
            expect(invokeAgentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
              type: 'string',
              value: 'invoke_agent',
            });
            expect(invokeAgentSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.invoke_agent');
            expect(invokeAgentSpan!.attributes['vercel.ai.operationId'].value).toBe('ai.generateText');

            const generateContentSpan = container.items.find(span => span.name === 'generate_content mock-model-id');
            expect(generateContentSpan!.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: expectedOrigin });
            expect(generateContentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
              type: 'string',
              value: 'generate_content',
            });
            expect(generateContentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({ type: 'integer', value: 40 });
            expect(generateContentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({ type: 'integer', value: 25 });
            expect(generateContentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({ type: 'integer', value: 15 });
            expect(generateContentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
              type: 'string',
              value: 'mock-model-id',
            });
            expect(generateContentSpan!.status).toBe('ok');
            expect(generateContentSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.generate_content');
            expect(generateContentSpan!.attributes['vercel.ai.operationId'].value).toBe('ai.generateText.doGenerate');

            const toolSpan = container.items.find(span => span.name === 'execute_tool getWeather');
            expect(toolSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({ type: 'string', value: 'execute_tool' });
            expect(toolSpan!.attributes[GEN_AI_TOOL_CALL_ID_ATTRIBUTE]).toEqual({ type: 'string', value: 'call-1' });
            expect(toolSpan!.status).toBe('error');
            expect(toolSpan!.attributes[ERROR_TYPE]?.value).toBe('Error');
            expect(toolSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.execute_tool');
            expect(toolSpan!.attributes[SENTRY_ORIGIN].value).toBe(expectedOrigin);
            expect(toolSpan!.attributes[GEN_AI_TOOL_NAME].value).toBe('getWeather');
          },
        })
        .expect({
          event: event => {
            errorEvent = event;
          },
        })
        .start()
        .completed();

      expect(transactionEvent!.transaction).toBe('main');

      expect(errorEvent!.tags).toMatchObject({ 'test-tag': 'test-value' });

      // The tool error bubbles out of the `ai` call as the SDK's wrapped `AI_ToolExecutionError`. The
      // channel subscriber deliberately doesn't self-capture v4 tool errors (that would double-report
      // alongside the bubbled error), so a single error event is produced in both modes.
      expect(errorEvent!.exception?.values).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'AI_ToolExecutionError',
            value: 'Error executing tool getWeather: Error in tool',
          }),
        ]),
      );
      // Both paths stamp the operation's call-site span onto the bubbled error, so the global
      // unhandled-rejection handler restores it and correlates the report to the transaction's root span.
      expect(errorEvent!.contexts!.trace!.trace_id).toBe(transactionEvent!.contexts!.trace!.trace_id);
      expect(errorEvent!.contexts!.trace!.span_id).toBe(transactionEvent!.contexts!.trace!.span_id);
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-error-in-tool-express.mjs', 'instrument.mjs', (createRunner, test) => {
    test('captures error in tool in express server', async () => {
      let transactionEvent: Event | undefined;
      let errorEvent: Event | undefined;

      const runner = createRunner()
        // The error and transaction/span envelopes can arrive in either order, so assert content, not order.
        .unordered()
        .expect({
          transaction: transaction => {
            transactionEvent = transaction;
          },
        })
        .expect({
          span: container => {
            expect(container.items).toHaveLength(3);
            const invokeAgentSpan = container.items.find(
              span => span.name === 'invoke_agent' && span.status === 'error',
            );
            expect(invokeAgentSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.invoke_agent');
            expect(invokeAgentSpan!.attributes['vercel.ai.operationId'].value).toBe('ai.generateText');

            const generateContentSpan = container.items.find(span => span.name === 'generate_content mock-model-id');
            expect(generateContentSpan!.status).toBe('ok');
            expect(generateContentSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.generate_content');

            const toolSpan = container.items.find(span => span.name === 'execute_tool getWeather');
            expect(toolSpan!.status).toBe('error');
            expect(toolSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.execute_tool');
            expect(toolSpan!.attributes[GEN_AI_TOOL_NAME].value).toBe('getWeather');
          },
        })
        .expect({
          event: event => {
            errorEvent = event;
          },
        })
        .start();

      await runner.makeRequest('get', '/test/error-in-tool', { expectError: true });
      await runner.completed();

      expect(transactionEvent!.transaction).toBe('GET /test/error-in-tool');
      expect(transactionEvent!.tags).toMatchObject({ 'test-tag': 'test-value' });

      expect(errorEvent!.tags).toMatchObject({ 'test-tag': 'test-value' });
      expect(errorEvent!.contexts!.trace!.trace_id).toBe(transactionEvent!.contexts!.trace!.trace_id);

      // The tool error bubbles out of the `ai` call as the SDK's wrapped `AI_ToolExecutionError` and is
      // captured once by the express error handler — the channel subscriber deliberately doesn't
      // self-capture v4 tool errors, so orchestrion and OTel produce the same single error event.
      expect(errorEvent!.exception?.values).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'AI_ToolExecutionError',
            value: 'Error executing tool getWeather: Error in tool',
          }),
        ]),
      );
      // The error is captured on the Express layer span (a child of the request transaction), so its
      // `span_id` is one of the transaction's spans rather than the transaction's own (root) span.
      const transactionSpanIds = [
        transactionEvent!.contexts!.trace!.span_id,
        ...(transactionEvent!.spans ?? []).map(span => span.span_id),
      ];
      expect(transactionSpanIds).toContain(errorEvent!.contexts!.trace!.span_id);
    });
  });
});
