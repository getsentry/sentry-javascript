import { afterAll, expect, describe } from 'vitest';
import {
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL, GEN_AI_GENERATE_CONTENT } from '@sentry/conventions/op';
import { SUPPORTS_REQUIRE_OF_ESM } from '../../../../../../utils';
import { cleanupChildProcesses, createEsmTests } from '../../../../../../utils/runner';
import { join } from 'node:path';

describe('Vercel AI calls with recording off (v7)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-no-recording.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('captures usage and tool errors for calls with recordInputs/recordOutputs: false', async () => {
        await createRunner()
          .unordered()
          .expect({
            event: event => {
              expect(event.exception?.values?.[0]).toMatchObject({
                value: 'Error in tool',
                mechanism: { type: 'auto.ai.vercelai', handled: false },
              });
            },
          })
          .expect({
            span: container => {
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const modelCalls = spans.filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT);
              expect(modelCalls).toHaveLength(2);
              for (const modelCall of modelCalls) {
                expect(modelCall.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
                expect(modelCall.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);
                expect(modelCall.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value).toBe('["tool-calls"]');
                expect(modelCall.attributes[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
                expect(modelCall.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
              }

              const streamAgent = spans.find(
                span => span.attributes['vercel.ai.operationId']?.value === 'ai.streamText',
              )!;
              expect(streamAgent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
              expect(streamAgent.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);

              const toolSpans = spans.filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_EXECUTE_TOOL);
              expect(toolSpans).toHaveLength(2);
              toolSpans.forEach(span => expect(span.status).toBe('error'));
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.0.163' } },
  );

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-no-recording.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('records output messages when only recordInputs is false', async () => {
        await createRunner()
          .withEnv({ RECORD_OUTPUTS: '1' })
          .unordered()
          .expect({
            span: container => {
              const modelCalls = container.items.filter(
                span => span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT,
              );
              expect(modelCalls).toHaveLength(2);
              for (const modelCall of modelCalls) {
                expect(modelCall.attributes[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
                expect(modelCall.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toContain('getWeather');
              }
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.0.163' } },
  );

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-no-recording.mjs',
    'instrument-eve.mjs',
    (createRunner, test) => {
      test('records usage but no output messages under eve when ai withheld the result', async () => {
        await createRunner()
          .unordered()
          .expect({
            span: container => {
              const modelCalls = container.items.filter(
                span => span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT,
              );
              expect(modelCalls).toHaveLength(2);
              for (const modelCall of modelCalls) {
                expect(modelCall.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
                expect(modelCall.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
              }

              const streamAgent = container.items.find(
                span => span.attributes['vercel.ai.operationId']?.value === 'ai.streamText',
              )!;
              expect(streamAgent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
              expect(streamAgent.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();

              const toolSpans = container.items.filter(
                span => span.attributes[SENTRY_OP]?.value === GEN_AI_EXECUTE_TOOL,
              );
              toolSpans.forEach(span => expect(span.attributes[GEN_AI_TOOL_CALL_RESULT]).toBeUndefined());
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.0.163' } },
  );

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-no-recording.mjs',
    'instrument-unsampled.mjs',
    (createRunner, test) => {
      test('captures the real tool error in an unsampled trace with recordInputs/recordOutputs: false', async () => {
        await createRunner()
          .withEnv({ UNSAMPLED: '1' })
          .unordered()
          .expect({
            event: event => {
              expect(event.exception?.values?.[0]).toMatchObject({
                value: 'Error in tool',
                mechanism: { type: 'auto.ai.vercelai', handled: false },
              });
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.0.163' } },
  );

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-error-in-tool.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('records no tool call result for a failed tool, since the span status and error event carry it', async () => {
        await createRunner()
          .unordered()
          .expect({
            span: container => {
              const toolSpan = container.items.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_EXECUTE_TOOL);
              expect(toolSpan?.status).toBe('error');
              expect(toolSpan?.attributes[GEN_AI_TOOL_CALL_RESULT]).toBeUndefined();
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.0.163' } },
  );
});

describe('Vercel AI recording functions (v7)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-recording-functions.mjs',
    'instrument-with-recording-functions.mjs',
    (createRunner, test) => {
      test('decides content recording per span when the options are functions', async () => {
        await createRunner()
          .expect({
            span: container => {
              const recorded = (operationId: string): { inputs: boolean; outputs: boolean }[] =>
                container.items
                  .filter(span => span.attributes['vercel.ai.operationId']?.value === operationId)
                  .map(span => ({
                    inputs: GEN_AI_INPUT_MESSAGES in span.attributes,
                    outputs: GEN_AI_OUTPUT_MESSAGES in span.attributes,
                  }));

              // `recordOutputs` skips `generateText` by type; the scope tag decides the rest.
              expect(recorded('ai.generateText')).toEqual([
                { inputs: true, outputs: false },
                { inputs: false, outputs: false },
              ]);
              expect(recorded('ai.generateText.doGenerate')).toEqual([
                { inputs: true, outputs: true },
                { inputs: false, outputs: false },
              ]);
              // The scenario makes the scope private while the stream is read, after both spans started.
              expect(recorded('ai.streamText')).toEqual([{ inputs: true, outputs: true }]);
              expect(recorded('ai.streamText.doStream')).toEqual([{ inputs: true, outputs: true }]);
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.0.0' }, failsOnCjs: !SUPPORTS_REQUIRE_OF_ESM },
  );
});
