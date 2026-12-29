import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_GENERATE_CONTENT, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../../utils/runner';

const expectedOrigin = 'auto.ai.vercelai';

describe('Vercel AI integration (v4)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario-stream-text.mjs', 'instrument.mjs', (createRunner, test) => {
    test('creates ai spans for streamText (doStream)', async () => {
      await createRunner()
        .expect({ transaction: { transaction: 'main' } })
        .expect({
          span: container => {
            expect(container.items).toHaveLength(2);

            const invokeAgentSpan = container.items.find(span => span.name === 'invoke_agent');
            expect(invokeAgentSpan!.status).toBe('ok');
            expect(invokeAgentSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.invoke_agent');
            expect(invokeAgentSpan!.attributes[SENTRY_ORIGIN].value).toBe(expectedOrigin);
            expect(invokeAgentSpan!.attributes['vercel.ai.operationId'].value).toBe('ai.streamText');
            expect(invokeAgentSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('mock-model-id');
            // Aggregated over the drained stream: v4 reports `promptTokens`/`completionTokens`, which the
            // subscriber normalizes to input/output token attributes.
            expect(invokeAgentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
            expect(invokeAgentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(20);
            expect(invokeAgentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(30);
            expect(invokeAgentSpan!.attributes[GEN_AI_OUTPUT_MESSAGES].value).toContain('Stream response!');

            const generateContentSpan = container.items.find(span => span.name === 'generate_content mock-model-id');
            expect(generateContentSpan!.status).toBe('ok');
            expect(generateContentSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.generate_content');
            expect(generateContentSpan!.attributes[SENTRY_ORIGIN].value).toBe(expectedOrigin);
            expect(generateContentSpan!.attributes['vercel.ai.operationId'].value).toBe('ai.streamText.doStream');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-stream-text-errors.mjs', 'instrument.mjs', (createRunner, test) => {
    test('captures the error of a failed streamText call, but not of a cancelled one', async () => {
      await createRunner()
        .ignore('transaction', 'span')
        .expect({
          event: {
            exception: {
              values: [{ value: 'Provider is down', mechanism: { type: 'auto.ai.vercelai', handled: false } }],
            },
          },
        })
        .expect({ event: { message: 'done' } })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-stream-object.mjs', 'instrument-streamed.mjs', (createRunner, test) => {
    test('creates ai spans for streamObject (doStream)', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();

            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === expectedOrigin);
            expect(spans).toHaveLength(2);

            const invokeAgentSpan = spans.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_INVOKE_AGENT)!;
            expect(invokeAgentSpan.status).toBe('ok');
            expect(invokeAgentSpan.attributes[SENTRY_OP].value).toBe(GEN_AI_INVOKE_AGENT);
            expect(invokeAgentSpan.attributes[SENTRY_ORIGIN].value).toBe(expectedOrigin);
            expect(invokeAgentSpan.attributes['vercel.ai.operationId'].value).toBe('ai.streamObject');
            expect(invokeAgentSpan.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(15);
            expect(invokeAgentSpan.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(25);
            expect(invokeAgentSpan.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(40);

            const generateContentSpan = spans.find(
              span => span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT,
            )!;
            expect(generateContentSpan.status).toBe('ok');
            expect(generateContentSpan.parent_span_id).toBe(invokeAgentSpan.span_id);
            expect(generateContentSpan.attributes['vercel.ai.operationId'].value).toBe('ai.streamObject.doStream');
            expect(generateContentSpan.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(15);
            expect(generateContentSpan.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(25);
          },
        })
        .unordered()
        .start()
        .completed();
    });
  });
});
