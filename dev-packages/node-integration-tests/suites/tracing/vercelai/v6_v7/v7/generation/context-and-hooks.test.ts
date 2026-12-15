import { afterAll, expect, describe } from 'vitest';
import { SENTRY_OP, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL, GEN_AI_GENERATE_CONTENT, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { SUPPORTS_REQUIRE_OF_ESM } from '../../../../../../utils';
import { cleanupChildProcesses, createEsmAndCjsTests, createEsmTests } from '../../../../../../utils/runner';
import { join } from 'node:path';

describe('Vercel AI runtime and tool context (v7)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmTests(
    join(__dirname, '../..'),
    'scenario-runtime-context.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('records the context keys included in telemetry as span attributes', async () => {
        await createRunner()
          .expect({
            span: container => {
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              // Keys left out of `includeRuntimeContext`/`includeToolsContext` must not reach any span.
              expect(JSON.stringify(spans)).not.toMatch(/secret-runtime|secret-tool|apiToken|apiKey/);

              const generateSpans = spans.filter(
                span => span.attributes['vercel.ai.settings.context.requestId']?.value === 'req_generate',
              );
              expect(generateSpans.map(span => span.attributes[SENTRY_OP]?.value).sort()).toEqual([
                GEN_AI_EXECUTE_TOOL,
                GEN_AI_GENERATE_CONTENT,
                GEN_AI_GENERATE_CONTENT,
                GEN_AI_INVOKE_AGENT,
              ]);
              for (const span of generateSpans) {
                expect(span.attributes['vercel.ai.settings.context.tenantId']).toEqual({
                  type: 'string',
                  value: 'acme',
                });
              }

              const toolSpan = generateSpans.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_EXECUTE_TOOL);
              expect(toolSpan?.attributes['vercel.ai.tool_call.context.units']).toEqual({
                type: 'string',
                value: 'metric',
              });

              const streamSpans = spans.filter(
                span => span.attributes['vercel.ai.settings.context.requestId']?.value === 'req_stream',
              );
              expect(streamSpans.map(span => span.attributes[SENTRY_OP]?.value).sort()).toEqual([
                GEN_AI_GENERATE_CONTENT,
                GEN_AI_INVOKE_AGENT,
              ]);
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.0.154' } },
  );
});

describe('Vercel AI span hooks (v7)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(
    join(__dirname, '../..'),
    'scenario-recording-functions.mjs',
    'instrument-with-span-hooks.mjs',
    (createRunner, test) => {
      test('runs the span hooks at start in the caller context and at end after the response attributes', async () => {
        await createRunner()
          .expect({
            span: container => {
              const hooks = container.items
                .filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai')
                .map(span => [
                  span.attributes['vercel.ai.operationId']?.value,
                  span.attributes['test.start']?.value,
                  span.attributes['test.end']?.value,
                ]);
              expect(hooks.sort()).toEqual([
                ['ai.generateText', 'generateText:private', '30:response'],
                ['ai.generateText', 'generateText:public', '30:response'],
                ['ai.generateText.doGenerate', 'languageModelCall:private', '30:response'],
                ['ai.generateText.doGenerate', 'languageModelCall:public', '30:response'],
                ['ai.streamText', 'streamText:public', '30:no response'],
                ['ai.streamText.doStream', 'languageModelCall:public', '30:no response'],
              ]);
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { ai: '^7.0.0' }, failsOnCjs: !SUPPORTS_REQUIRE_OF_ESM },
  );
});
