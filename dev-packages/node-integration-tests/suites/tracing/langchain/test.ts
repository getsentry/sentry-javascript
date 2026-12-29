import { afterAll, describe, expect } from 'vitest';
import {
  ERROR_TYPE,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PIPELINE_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_REQUEST_TOP_P,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_RESPONSE_TOOL_CALLS,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  LANGCHAIN_CHAIN_NAME,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EMBEDDINGS, GEN_AI_EXECUTE_TOOL } from '@sentry/conventions/op';
import {
  GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE,
  GEN_AI_RESPONSE_STOP_REASON_ATTRIBUTE,
} from '../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';
import { createEsmTests } from '../../../utils/runner/createEsmAndCjsTests';

describe('LangChain integration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test('creates langchain related spans with genAI recording disabled', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain');
            expect(spans).toHaveLength(3);
            expect(spans.map(span => span.name).sort()).toEqual([
              'chat claude-3-5-sonnet-20241022',
              'chat claude-3-opus-20240229',
              'chat error-model',
            ]);

            const sonnetSpan = spans.find(span => span.name === 'chat claude-3-5-sonnet-20241022');
            expect(sonnetSpan!.status).toBe('ok');
            expect(sonnetSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
            expect(sonnetSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.langchain');
            expect(sonnetSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
            expect(sonnetSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(sonnetSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-5-sonnet-20241022');
            expect(sonnetSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE].value).toBe(0.7);
            expect(sonnetSpan!.attributes[GEN_AI_REQUEST_MAX_TOKENS].value).toBe(100);
            expect(sonnetSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
            expect(sonnetSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
            expect(sonnetSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);
            expect(sonnetSpan!.attributes[GEN_AI_RESPONSE_ID]).toBeDefined();
            expect(sonnetSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toBeDefined();
            expect(sonnetSpan!.attributes[GEN_AI_RESPONSE_STOP_REASON_ATTRIBUTE]).toBeDefined();

            const opusSpan = spans.find(span => span.name === 'chat claude-3-opus-20240229');
            expect(opusSpan!.status).toBe('ok');
            expect(opusSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
            expect(opusSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.langchain');
            expect(opusSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(opusSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-opus-20240229');
            expect(opusSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE].value).toBe(0.9);
            expect(opusSpan!.attributes[GEN_AI_REQUEST_TOP_P].value).toBe(0.95);
            expect(opusSpan!.attributes[GEN_AI_REQUEST_MAX_TOKENS].value).toBe(200);
            expect(opusSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
            expect(opusSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
            expect(opusSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);

            const errorSpan = spans.find(span => span.name === 'chat error-model');
            expect(errorSpan!.status).toBe('error');
            expect(errorSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
            expect(errorSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.langchain');
            expect(errorSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(errorSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('error-model');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('creates langchain related spans with genAI recording enabled', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain');
            expect(spans).toHaveLength(3);
            expect(spans.map(span => span.name).sort()).toEqual([
              'chat claude-3-5-sonnet-20241022',
              'chat claude-3-opus-20240229',
              'chat error-model',
            ]);

            const sonnetSpan = spans.find(span => span.name === 'chat claude-3-5-sonnet-20241022');
            expect(sonnetSpan!.status).toBe('ok');
            expect(sonnetSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
            expect(sonnetSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.langchain');
            expect(sonnetSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(sonnetSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-5-sonnet-20241022');
            expect(sonnetSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE].value).toBe(0.7);
            expect(sonnetSpan!.attributes[GEN_AI_REQUEST_MAX_TOKENS].value).toBe(100);
            expect(sonnetSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toBeDefined();
            expect(sonnetSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toBeDefined();
            expect(sonnetSpan!.attributes[GEN_AI_RESPONSE_ID]).toBeDefined();
            expect(sonnetSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toBeDefined();
            expect(sonnetSpan!.attributes[GEN_AI_RESPONSE_STOP_REASON_ATTRIBUTE]).toBeDefined();
            expect(sonnetSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
            expect(sonnetSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
            expect(sonnetSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);

            const opusSpan = spans.find(span => span.name === 'chat claude-3-opus-20240229');
            expect(opusSpan!.status).toBe('ok');
            expect(opusSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(opusSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-opus-20240229');
            expect(opusSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE].value).toBe(0.9);
            expect(opusSpan!.attributes[GEN_AI_REQUEST_TOP_P].value).toBe(0.95);
            expect(opusSpan!.attributes[GEN_AI_REQUEST_MAX_TOKENS].value).toBe(200);
            expect(opusSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toBeDefined();
            expect(opusSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toBeDefined();
            expect(opusSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
            expect(opusSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
            expect(opusSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);

            const errorSpan = spans.find(span => span.name === 'chat error-model');
            expect(errorSpan!.status).toBe('error');
            expect(errorSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(errorSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('error-model');
            expect(errorSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toBeDefined();
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-tools.mjs', 'instrument.mjs', (createRunner, test) => {
    test('creates langchain spans with tool calls', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain');
            expect(spans).toHaveLength(1);
            const [firstSpan] = spans;

            // [0] chat with tool_use stop reason
            expect(firstSpan!.name).toBe('chat claude-3-5-sonnet-20241022');
            expect(firstSpan!.status).toBe('ok');
            expect(firstSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
            expect(firstSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.langchain');
            expect(firstSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(firstSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-5-sonnet-20241022');
            expect(firstSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE].value).toBe(0.7);
            expect(firstSpan!.attributes[GEN_AI_REQUEST_MAX_TOKENS].value).toBe(150);
            expect(firstSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(20);
            expect(firstSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(30);
            expect(firstSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(50);
            expect(firstSpan!.attributes[GEN_AI_RESPONSE_STOP_REASON_ATTRIBUTE].value).toBe('tool_use');
            expect(firstSpan!.attributes[GEN_AI_RESPONSE_TOOL_CALLS]).toBeUndefined();
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-tools.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('records tool calls with genAI recording enabled', async () => {
      await createRunner()
        .expect({
          span: container => {
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain');
            expect(spans).toHaveLength(1);
            const toolCalls = JSON.parse(String(spans[0]!.attributes[GEN_AI_RESPONSE_TOOL_CALLS]?.value));
            expect(toolCalls).toEqual([
              {
                type: 'tool_call',
                id: 'toolu_01A09q90qw90lq917835lq9',
                name: 'get_weather',
                args: { location: 'San Francisco, CA' },
              },
            ]);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmTests(__dirname, 'scenario-openai-before-langchain.mjs', 'instrument.mjs', (createRunner, test) => {
    test('demonstrates timing issue with duplicate spans', async () => {
      const runner = createRunner();
      const spansPromise = runner.collectStreamedSpansUntilSegment('main');

      await runner.start().completed();

      const spans = (await spansPromise).filter(
        span =>
          span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain' ||
          span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic',
      );
      expect(spans).toHaveLength(2);
      const anthropicSpan = spans.find(span => span.attributes[SENTRY_ORIGIN].value === 'auto.ai.anthropic');
      expect(anthropicSpan!.name).toBe('chat claude-3-5-sonnet-20241022');

      // LangChain call is instrumented by LangChain.
      const langchainSpan = spans.find(span => span.attributes[SENTRY_ORIGIN].value === 'auto.ai.langchain');
      expect(langchainSpan!.name).toBe('chat claude-3-5-sonnet-20241022');
    });
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario-system-instructions.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('keeps system messages in the input messages', async () => {
        await createRunner()
          .expect({
            span: container => {
              expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain',
              );
              expect(spans).toHaveLength(1);
              const [firstSpan] = spans;

              expect(firstSpan!.name).toBe('chat claude-3-5-sonnet-20241022');
              expect(firstSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
              expect(firstSpan!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]).toBeUndefined();
              expect(firstSpan!.attributes[GEN_AI_INPUT_MESSAGES].value).toBe(
                JSON.stringify([
                  { role: 'system', content: 'You are a helpful assistant' },
                  { role: 'user', content: 'Hello' },
                ]),
              );
            },
          })
          .start()
          .completed();
      });
    },
  );

  createEsmAndCjsTests(
    __dirname,
    'scenario-tool-message-error.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('marks the tool span as failed when a tool returns an error `ToolMessage`', { timeout: 30000 }, async () => {
        await createRunner()
          .expect({
            span: container => {
              const toolSpans = container.items.filter(
                span => span.attributes[SENTRY_OP]?.value === GEN_AI_EXECUTE_TOOL,
              );
              expect(toolSpans).toHaveLength(2);

              const failedSpan = toolSpans.find(span => span.name === 'execute_tool failing_tool')!;
              expect(failedSpan.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.langchain');
              expect(failedSpan.status).toBe('error');
              expect(failedSpan.attributes[ERROR_TYPE]?.value).toBe('tool_error');
              expect(failedSpan.attributes[GEN_AI_TOOL_CALL_RESULT]?.value).toBe('Upstream returned 502');

              const succeededSpan = toolSpans.find(span => span.name === 'execute_tool succeeding_tool')!;
              expect(succeededSpan.status).toBe('ok');
              expect(succeededSpan.attributes[ERROR_TYPE]).toBeUndefined();
            },
          })
          .start()
          .completed();
      });
    },
  );

  createEsmAndCjsTests(__dirname, 'scenario-chain.mjs', 'instrument.mjs', (createRunner, test) => {
    test('uses runName for chain spans instead of unknown_chain', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain');
            expect(spans).toHaveLength(4);
            expect(spans.map(span => span.name).sort()).toEqual([
              'chat claude-3-5-sonnet-20241022',
              'invoke_agent',
              'invoke_agent format_prompt',
              'invoke_agent parse_output',
            ]);

            const formatPromptSpan = spans.find(span => span.name === 'invoke_agent format_prompt');
            expect(formatPromptSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.invoke_agent');
            expect(formatPromptSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.langchain');
            expect(formatPromptSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('invoke_agent');
            expect(formatPromptSpan!.attributes[GEN_AI_PIPELINE_NAME].value).toBe('format_prompt');
            expect(formatPromptSpan!.attributes[LANGCHAIN_CHAIN_NAME]).toBeUndefined();

            const chatSpan = spans.find(span => span.name === 'chat claude-3-5-sonnet-20241022');
            expect(chatSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
            expect(chatSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.langchain');

            const parseOutputSpan = spans.find(span => span.name === 'invoke_agent parse_output');
            expect(parseOutputSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.invoke_agent');
            expect(parseOutputSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.langchain');
            expect(parseOutputSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('invoke_agent');
            expect(parseOutputSpan!.attributes[GEN_AI_PIPELINE_NAME].value).toBe('parse_output');
            expect(parseOutputSpan!.attributes[LANGCHAIN_CHAIN_NAME]).toBeUndefined();

            const unknownChainSpan = spans.find(span => span.name === 'invoke_agent');
            expect(unknownChainSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.invoke_agent');
            expect(unknownChainSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('invoke_agent');
            expect(unknownChainSpan!.attributes[GEN_AI_PIPELINE_NAME]).toBeUndefined();
            expect(unknownChainSpan!.attributes[LANGCHAIN_CHAIN_NAME]).toBeUndefined();
          },
        })
        .start()
        .completed();
    });
  });

  // =========================================================================
  // Embeddings tests
  // =========================================================================

  createEsmAndCjsTests(__dirname, 'scenario-embeddings.mjs', 'instrument.mjs', (createRunner, test) => {
    test('creates embedding spans with genAI recording disabled', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain');
            expect(spans).toHaveLength(3);
            expect(spans.map(span => span.name).sort()).toEqual([
              'embeddings error-model',
              'embeddings text-embedding-3-small',
              'embeddings text-embedding-3-small',
            ]);

            const successfulSpans = spans.filter(
              span => span.name === 'embeddings text-embedding-3-small' && span.status === 'ok',
            );
            expect(successfulSpans).toHaveLength(2);
            for (const span of successfulSpans) {
              expect(span.attributes[SENTRY_OP].value).toBe(GEN_AI_EMBEDDINGS);
              expect(span.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.langchain');
              expect(span.attributes[GEN_AI_OPERATION_NAME].value).toBe('embeddings');
              expect(span.attributes[GEN_AI_PROVIDER_NAME].value).toBe('openai');
              expect(span.attributes[GEN_AI_REQUEST_MODEL].value).toBe('text-embedding-3-small');
              expect(span.attributes[GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE].value).toBe(1536);
            }

            const errorSpan = spans.find(span => span.name === 'embeddings error-model');
            expect(errorSpan!.status).toBe('error');
            expect(errorSpan!.attributes[SENTRY_OP].value).toBe(GEN_AI_EMBEDDINGS);
            expect(errorSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('openai');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-embeddings.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('creates embedding spans with genAI recording enabled', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain');
            expect(spans).toHaveLength(3);
            expect(spans.map(span => span.name).sort()).toEqual([
              'embeddings error-model',
              'embeddings text-embedding-3-small',
              'embeddings text-embedding-3-small',
            ]);

            const querySpan = spans.find(span => span.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value === 'Hello world');
            expect(querySpan!.name).toBe('embeddings text-embedding-3-small');
            expect(querySpan!.status).toBe('ok');
            expect(querySpan!.attributes[GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE].value).toBe(1536);

            const documentsSpan = spans.find(
              span =>
                span.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value ===
                JSON.stringify(['First document', 'Second document']),
            );
            expect(documentsSpan!.name).toBe('embeddings text-embedding-3-small');
            expect(documentsSpan!.status).toBe('ok');

            const errorSpan = spans.find(span => span.name === 'embeddings error-model');
            expect(errorSpan!.status).toBe('error');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-conversation-id.mjs', 'instrument.mjs', (createRunner, test) => {
    test('derives gen_ai.conversation.id from the invoke config and lets a scope id win', async () => {
      await createRunner()
        .expect({
          span: container => {
            // Four invocations, each producing the outer chain span, the lambda step span and the chat span.
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain');
            expect(spans).toHaveLength(12);
            const idsByName = (name: string): (string | undefined)[] =>
              spans
                .filter(span => span.name === name)
                .sort((a, b) => a.start_timestamp - b.start_timestamp)
                .map(span => span.attributes[GEN_AI_CONVERSATION_ID]?.value as string | undefined);

            // The id reaches the chain span, the child lambda span and the child chat span alike.
            const expected = ['thread_from_config', 'session_from_config', 'conversation_from_scope', undefined];
            expect(idsByName('invoke_agent weather_chain')).toEqual(expected);
            expect(idsByName('invoke_agent format_prompt')).toEqual(expected);
            expect(idsByName('chat claude-3-5-sonnet-20241022')).toEqual(expected);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario-recording-functions.mjs',
    'instrument-with-recording-functions.mjs',
    (createRunner, test) => {
      test('decides content recording per call when the options are functions', async () => {
        await createRunner()
          .expect({
            span: container => {
              const recorded = Object.fromEntries(
                container.items
                  .filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain')
                  .map(span => [
                    span.attributes[GEN_AI_RESPONSE_ID]?.value,
                    {
                      inputs: GEN_AI_INPUT_MESSAGES in span.attributes,
                      outputs: GEN_AI_RESPONSE_TEXT in span.attributes,
                    },
                  ]),
              );
              expect(recorded).toEqual({
                msg_public: { inputs: true, outputs: true },
                msg_private: { inputs: false, outputs: false },
              });
            },
          })
          .start()
          .completed();
      });
    },
  );

  createEsmAndCjsTests(
    __dirname,
    'scenario-recording-functions.mjs',
    'instrument-with-span-hooks.mjs',
    (createRunner, test) => {
      test('runs the span hooks at start in the caller context and at end with the LLM result', async () => {
        await createRunner()
          .expect({
            span: container => {
              const hooksById = Object.fromEntries(
                container.items
                  .filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain')
                  .map(span => [
                    span.attributes[GEN_AI_RESPONSE_ID]?.value,
                    [span.attributes['test.start']?.value, span.attributes['test.end']?.value],
                  ]),
              );
              expect(hooksById).toEqual({
                msg_public: ['public:public', 'Paris.'],
                msg_private: ['private:private', 'Paris.'],
              });
            },
          })
          .start()
          .completed();
      });
    },
  );

  createEsmAndCjsTests(
    __dirname,
    'scenario-tools.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates a chat span on 0.1', async () => {
        await createRunner()
          .expect({
            span: container => {
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.langchain',
              );
              expect(spans).toHaveLength(1);
              expect(spans[0]!.status).toBe('ok');
              expect(spans[0]!.attributes[SENTRY_OP]?.value).toBe('gen_ai.chat');
              expect(spans[0]!.attributes[GEN_AI_RESPONSE_MODEL]?.value).toBe('claude-3-5-sonnet-20241022');
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { '@langchain/core': '0.1.63', '@langchain/anthropic': '0.1.21' } },
  );
});
