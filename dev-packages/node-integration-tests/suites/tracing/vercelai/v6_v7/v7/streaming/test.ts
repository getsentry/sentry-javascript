import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_TOOL_NAME,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  SENTRY_OP,
} from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL, GEN_AI_GENERATE_CONTENT, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { cleanupChildProcesses, createEsmTests } from '../../../../../../utils/runner';
import { registerVercelAiStreamingTests } from '../../suite';
import { join } from 'node:path';

describe('Vercel AI integration (version 7)', () => {
  registerVercelAiStreamingTests('7', '^7.0.0');
});

// Regression test for https://github.com/getsentry/sentry-javascript/issues/26403: on `ai` 7.0.168-7.0.173,
// streamText with tools failed with "ReadableStream is locked" once Sentry was loaded, at any sample rate.
describe('Vercel AI streamText with tools on a real provider (v7)', () => {
  const additionalDependencies = { ai: '^7.0.174', '@ai-sdk/openai': '^4.0.118' };

  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-openai-stream-tools.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('returns the streamed text and records the model and tool calls', async () => {
        await createRunner()
          .unordered()
          .expect({
            event: event => {
              expect(event.message).toBe('streamText returned: Sunny, 72°F.');
            },
          })
          .expect({
            span: container => {
              const modelCalls = container.items.filter(
                span => span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT,
              );
              expect(modelCalls).toHaveLength(2);
              for (const modelCall of modelCalls) {
                expect(modelCall.status).toBe('ok');
                expect(modelCall.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
                expect(modelCall.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);
              }

              const toolSpan = container.items.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_EXECUTE_TOOL);
              expect(toolSpan?.status).toBe('ok');
              expect(toolSpan?.attributes[GEN_AI_TOOL_NAME]?.value).toBe('getWeather');
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies },
  );

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-openai-stream-tools.mjs',
    'instrument-unsampled.mjs',
    (createRunner, test) => {
      test('returns the streamed text in an unsampled trace', async () => {
        await createRunner()
          .unordered()
          .expect({
            event: event => {
              expect(event.message).toBe('streamText returned: Sunny, 72°F.');
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies },
  );
});

describe('Vercel AI streamText with an in-stream retry (v7)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-stream-text-retry.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('marks the retried attempt as failed and the retry and operation as ok', async () => {
        await createRunner()
          .expect({
            span: container => {
              const [failedAttempt, retry, ...rest] = container.items
                .filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT)
                .sort((a, b) => a.start_timestamp - b.start_timestamp);
              expect(rest).toHaveLength(0);

              expect(failedAttempt?.status).toBe('error');
              expect(failedAttempt?.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toBeUndefined();

              expect(retry?.status).toBe('ok');
              expect(retry?.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);

              const invokeAgent = container.items.find(
                span => span.attributes[SENTRY_OP]?.value === GEN_AI_INVOKE_AGENT,
              );
              expect(invokeAgent?.status).toBe('ok');
              expect(invokeAgent?.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.1.5' } },
  );
});

describe('Vercel AI streamText with streamRetries (v7)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-stream-text-stream-retries.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('captures no error for an attempt that ai retries', async () => {
        await createRunner()
          .ignore('span')
          .expect({ event: { message: '2 attempts, finish reason stop' } })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.1.14' } },
  );
});
