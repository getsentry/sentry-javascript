import { afterAll, expect, describe } from 'vitest';
import {
  GEN_AI_FUNCTION_ID,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_ENVIRONMENT,
  SENTRY_IS_LOCALHOST,
  SENTRY_OP,
  SENTRY_ORIGIN,
  SENTRY_RELEASE,
  SENTRY_SDK_NAME,
  SENTRY_SDK_VERSION,
  SENTRY_SEGMENT_ID,
  SENTRY_SEGMENT_NAME,
  SENTRY_TRACE_LIFECYCLE,
} from '@sentry/conventions/attributes';
import { GEN_AI_DECIDE, GEN_AI_EXECUTE_TOOL, GEN_AI_EXTRACT, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import type { SerializedStreamedSpan } from '@sentry/core';
import { SDK_VERSION } from '@sentry/core';
import { EXPECTED_SDK_NAME } from '../../../../../../utils';
import { cleanupChildProcesses, createEsmTests } from '../../../../../../utils/runner';
import { join } from 'node:path';

describe('Vercel AI integration experimental_decide', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-decide.mjs',
    'instrument-decide.mjs',
    (createRunner, test) => {
      test('creates a decide span', async () => {
        await createRunner()
          .expect({
            span: container => {
              const decideSpan = container.items.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_DECIDE)!;
              expect(decideSpan.name).toBe('decide typesafe-ai/jev');
              expect(decideSpan.status).toBe('ok');
              expect(decideSpan.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.vercelai');
              expect(decideSpan.attributes[GEN_AI_OPERATION_NAME]?.value).toBe('decide');
              expect(decideSpan.attributes[GEN_AI_PROVIDER_NAME]?.value).toBe('gateway');
              expect(decideSpan.attributes[GEN_AI_FUNCTION_ID]?.value).toBe('ticket-triage');
              expect(decideSpan.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('typesafe-ai/jev');
              expect(decideSpan.attributes[GEN_AI_RESPONSE_MODEL]?.value).toBe('typesafe-ai/jev');
              expect(decideSpan.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(275);
              expect(decideSpan.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);
              expect(decideSpan.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(295);
              expect(JSON.parse(decideSpan.attributes[GEN_AI_INPUT_MESSAGES]?.value as string)).toEqual([
                {
                  type: 'evaluation',
                  state: [
                    { type: 'text', text: 'I cannot log in, and I also want a refund for last month.' },
                    { type: 'file', mediaType: 'image/png', data: '[Blob substitute]' },
                  ],
                  questions: {
                    authIssue: { type: 'noul', instructions: 'Is there a login problem?' },
                    department: {
                      type: 'choice',
                      instructions: 'Which team should handle this?',
                      criteria: { billing: 'Charges and refunds', technical: 'Bugs and outages' },
                    },
                    wantsRefund: { type: 'noul', instructions: 'Is a refund requested?' },
                    urgency: {
                      type: 'score',
                      instructions: 'How urgent is this ticket?',
                      criteria: ['low', 'medium', 'high'],
                    },
                  },
                },
              ]);
              expect(JSON.parse(decideSpan.attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string)).toEqual([
                {
                  type: 'evaluation',
                  answers: {
                    authIssue: { type: 'noul', noul: 0.97 },
                    department: {
                      type: 'choice',
                      choice: 'billing',
                      probabilities: { billing: 0.64, technical: 0.36 },
                      confidence: 0.28,
                    },
                    wantsRefund: { type: 'noul', noul: 0.99 },
                    urgency: { type: 'score', score: 1.8, probabilities: { 0: 0, 1: 0.2, 2: 0.8 } },
                  },
                },
              ]);
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: '^7.0.128',
      },
    },
  );

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-decide-in-tool.mjs',
    'instrument-decide.mjs',
    (createRunner, test) => {
      test("records the agent's functionId on a decide span inside a tool", async () => {
        await createRunner()
          .expect({
            span: container => {
              const invokeAgentSpan = container.items.find(
                span => span.attributes[SENTRY_OP]?.value === GEN_AI_INVOKE_AGENT,
              )!;
              const toolSpan = container.items.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_EXECUTE_TOOL)!;
              const decideSpan = container.items.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_DECIDE)!;
              expect(invokeAgentSpan.attributes[GEN_AI_FUNCTION_ID]?.value).toBe('support');
              expect(decideSpan.parent_span_id).toBe(toolSpan.span_id);
              expect(toolSpan.parent_span_id).toBe(invokeAgentSpan.span_id);
              expect(decideSpan.attributes[GEN_AI_FUNCTION_ID]?.value).toBe('support');
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: '^7.0.128',
      },
    },
  );

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-decide.mjs',
    'instrument-decide-no-recording.mjs',
    (createRunner, test) => {
      test('does not record inputs or outputs when recording is off', async () => {
        await createRunner()
          .expect({
            span: container => {
              const decideSpan = container.items.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_DECIDE)!;
              expect(decideSpan.attributes[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
              expect(decideSpan.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
              // State, questions and answers must not come back through another attribute. Only the attributes
              // are checked (timestamps could match a number), and `probabilities` only occurs in answers.
              expect(JSON.stringify(decideSpan.attributes)).not.toMatch(
                /cannot log in|Charges and refunds|probabilities/,
              );
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: '^7.0.128',
      },
    },
  );
});

describe('Vercel AI integration experimental_extract', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  function getExtractSpans(container: { items: SerializedStreamedSpan[] }): {
    extractSpan: SerializedStreamedSpan;
    segmentSpan: SerializedStreamedSpan;
  } {
    const extractSpans = container.items.filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_EXTRACT);
    expect(extractSpans).toHaveLength(1);
    return { extractSpan: extractSpans[0]!, segmentSpan: container.items.find(span => span.is_segment)! };
  }

  function expectedBaseAttributes(segmentSpan: SerializedStreamedSpan): Record<string, unknown> {
    return {
      [SENTRY_ORIGIN]: { type: 'string', value: 'auto.ai.vercelai' },
      [SENTRY_OP]: { type: 'string', value: GEN_AI_EXTRACT },
      [GEN_AI_OPERATION_NAME]: { type: 'string', value: 'extract' },
      [GEN_AI_PROVIDER_NAME]: { type: 'string', value: 'gateway' },
      'vercel.ai.model.provider': { type: 'string', value: 'gateway' },
      [GEN_AI_REQUEST_MODEL]: { type: 'string', value: 'cloudflare/clairic' },
      'vercel.ai.settings.maxRetries': { type: 'integer', value: 2 },
      [GEN_AI_USAGE_INPUT_TOKENS]: { type: 'integer', value: 50 },
      [GEN_AI_USAGE_OUTPUT_TOKENS]: { type: 'integer', value: 4 },
      [GEN_AI_USAGE_TOTAL_TOKENS]: { type: 'integer', value: 54 },
      [GEN_AI_RESPONSE_MODEL]: { type: 'string', value: 'cloudflare/clairic' },
      [SENTRY_TRACE_LIFECYCLE]: { type: 'string', value: 'stream' },
      [SENTRY_SEGMENT_NAME]: { type: 'string', value: segmentSpan.name },
      [SENTRY_SEGMENT_ID]: { type: 'string', value: segmentSpan.span_id },
      [SENTRY_SDK_NAME]: { type: 'string', value: EXPECTED_SDK_NAME },
      [SENTRY_SDK_VERSION]: { type: 'string', value: SDK_VERSION },
      [SENTRY_RELEASE]: { type: 'string', value: '1.0' },
      [SENTRY_ENVIRONMENT]: { type: 'string', value: 'production' },
      [SENTRY_IS_LOCALHOST]: { type: 'boolean', value: false },
    };
  }

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-extract.mjs',
    'instrument-decide.mjs',
    (createRunner, test) => {
      test('creates an extract span', async () => {
        await createRunner()
          .expect({
            span: container => {
              const { extractSpan, segmentSpan } = getExtractSpans(container);
              expect(extractSpan.name).toBe('extract cloudflare/clairic');
              expect(extractSpan.status).toBe('ok');
              expect(extractSpan.attributes).toEqual({
                ...expectedBaseAttributes(segmentSpan),
                [GEN_AI_INPUT_MESSAGES]: {
                  type: 'string',
                  value: JSON.stringify([
                    {
                      state: 'Invoice INV-2291 from Northwind Supply. Total due: $1,080.',
                      fields: {
                        invoiceNumber: { type: 'text', instructions: 'The invoice number' },
                        total: { type: 'number', instructions: 'The total amount due' },
                      },
                    },
                  ]),
                },
                [GEN_AI_OUTPUT_MESSAGES]: {
                  type: 'string',
                  value: JSON.stringify([
                    {
                      answers: {
                        invoiceNumber: { type: 'text', value: 'INV-2291', confidence: 0.98 },
                        total: { type: 'number', value: 1080, confidence: 0.95 },
                      },
                    },
                  ]),
                },
              });
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: '^7.0.178',
      },
    },
  );

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-extract.mjs',
    'instrument-decide-no-recording.mjs',
    (createRunner, test) => {
      test('does not record inputs or outputs when recording is off', async () => {
        await createRunner()
          .expect({
            span: container => {
              const { extractSpan, segmentSpan } = getExtractSpans(container);
              expect(extractSpan.attributes).toEqual(expectedBaseAttributes(segmentSpan));
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: '^7.0.178',
      },
    },
  );
});
