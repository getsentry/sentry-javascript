import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_REQUEST_STREAM_ATTRIBUTE } from '../../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../../utils/runner';

describe('OpenAI integration (V6)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario-chat.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates openai related spans with genAI recording disabled (v6)', async () => {
        const runner = createRunner();
        const spansPromise = runner.collectStreamedSpansUntilSegment('main');

        await runner.start().completed();

        const allSpans = await spansPromise;
        const spans = allSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.openai');
        expect(spans).toHaveLength(6);
        const chatCompletionSpan = spans.find(
          span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'chatcmpl-mock123',
        );
        expect(chatCompletionSpan!.name).toBe('chat gpt-3.5-turbo');
        expect(chatCompletionSpan!.status).toBe('ok');
        expect(chatCompletionSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(chatCompletionSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(chatCompletionSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-3.5-turbo',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE]).toEqual({
          type: 'double',
          value: 0.7,
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-3.5-turbo',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_RESPONSE_ID]).toEqual({
          type: 'string',
          value: 'chatcmpl-mock123',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]).toEqual({
          type: 'string',
          value: '["stop"]',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 15,
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 25,
        });

        const responsesSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'resp_mock456');
        expect(responsesSpan!.name).toBe('chat gpt-3.5-turbo');
        expect(responsesSpan!.status).toBe('ok');
        expect(responsesSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(responsesSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(responsesSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(responsesSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({ type: 'string', value: 'openai' });
        expect(responsesSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-3.5-turbo',
        });
        expect(responsesSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-3.5-turbo',
        });
        expect(responsesSpan!.attributes[GEN_AI_RESPONSE_ID]).toEqual({
          type: 'string',
          value: 'resp_mock456',
        });
        expect(responsesSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]).toEqual({
          type: 'string',
          value: '["completed"]',
        });
        expect(responsesSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 5,
        });
        expect(responsesSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 8,
        });
        expect(responsesSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 13,
        });

        const nonStreamingErrorSpan = spans.find(
          span => span.name === 'chat error-model' && span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
        );
        expect(nonStreamingErrorSpan!.status).toBe('error');
        expect(nonStreamingErrorSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toBeUndefined();
        expect(nonStreamingErrorSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(nonStreamingErrorSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(nonStreamingErrorSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(nonStreamingErrorSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(nonStreamingErrorSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'error-model',
        });

        const streamingChatCompletionSpan = spans.find(
          span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'chatcmpl-stream-123',
        );
        expect(streamingChatCompletionSpan!.name).toBe('chat gpt-4');
        expect(streamingChatCompletionSpan!.status).toBe('ok');
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(streamingChatCompletionSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(streamingChatCompletionSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-4',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE]).toEqual({
          type: 'double',
          value: 0.8,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toEqual({
          type: 'boolean',
          value: true,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-4',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_ID]).toEqual({
          type: 'string',
          value: 'chatcmpl-stream-123',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]).toEqual({
          type: 'string',
          value: '["stop"]',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 12,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 18,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 30,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_STREAMING]).toEqual({
          type: 'boolean',
          value: true,
        });

        const streamingResponsesSpan = spans.find(
          span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'resp_stream_456',
        );
        expect(streamingResponsesSpan!.name).toBe('chat gpt-4');
        expect(streamingResponsesSpan!.status).toBe('ok');
        expect(streamingResponsesSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(streamingResponsesSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(streamingResponsesSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-4',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toEqual({
          type: 'boolean',
          value: true,
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-4',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_RESPONSE_ID]).toEqual({
          type: 'string',
          value: 'resp_stream_456',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]).toEqual({
          type: 'string',
          value: '["in_progress","completed"]',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 6,
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 16,
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_RESPONSE_STREAMING]).toEqual({
          type: 'boolean',
          value: true,
        });

        const streamingErrorSpan = spans.find(
          span => span.name === 'chat error-model' && span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
        );
        expect(streamingErrorSpan!.status).toBe('error');
        expect(streamingErrorSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(streamingErrorSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'error-model',
        });
        expect(streamingErrorSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toEqual({
          type: 'boolean',
          value: true,
        });
        expect(streamingErrorSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(streamingErrorSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(streamingErrorSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
      });
    },
    {
      additionalDependencies: {
        openai: '6.0.0',
      },
    },
  );

  createEsmAndCjsTests(
    __dirname,
    'scenario-chat.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('creates openai related spans with genAI recording enabled (v6)', async () => {
        const runner = createRunner();
        const spansPromise = runner.collectStreamedSpansUntilSegment('main');

        await runner.start().completed();

        const allSpans = await spansPromise;
        const spans = allSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.openai');
        expect(spans).toHaveLength(6);
        const chatCompletionSpan = spans.find(
          span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'chatcmpl-mock123',
        );
        expect(chatCompletionSpan!.name).toBe('chat gpt-3.5-turbo');
        expect(chatCompletionSpan!.status).toBe('ok');
        expect(chatCompletionSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(chatCompletionSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(chatCompletionSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-3.5-turbo',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE]).toEqual({
          type: 'double',
          value: 0.7,
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toEqual({
          type: 'string',
          value: '[{"role":"user","content":"What is the capital of France?"}]',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]).toEqual({
          type: 'string',
          value: '[{"type":"text","content":"You are a helpful assistant."}]',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-3.5-turbo',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_RESPONSE_ID]).toEqual({
          type: 'string',
          value: 'chatcmpl-mock123',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]).toEqual({
          type: 'string',
          value: '["stop"]',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toEqual({
          type: 'string',
          value: '["Hello from OpenAI mock!"]',
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 15,
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 25,
        });

        const responsesSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'resp_mock456');
        expect(responsesSpan!.name).toBe('chat gpt-3.5-turbo');
        expect(responsesSpan!.status).toBe('ok');
        expect(responsesSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(responsesSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(responsesSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(responsesSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({ type: 'string', value: 'openai' });
        expect(responsesSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-3.5-turbo',
        });
        expect(responsesSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toEqual({
          type: 'string',
          value: 'Translate this to French: Hello',
        });
        expect(responsesSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toEqual({
          type: 'string',
          value: 'Response to: Translate this to French: Hello',
        });
        expect(responsesSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]).toEqual({
          type: 'string',
          value: '["completed"]',
        });
        expect(responsesSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-3.5-turbo',
        });
        expect(responsesSpan!.attributes[GEN_AI_RESPONSE_ID]).toEqual({
          type: 'string',
          value: 'resp_mock456',
        });
        expect(responsesSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 5,
        });
        expect(responsesSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 8,
        });
        expect(responsesSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 13,
        });

        const nonStreamingErrorSpan = spans.find(
          span => span.name === 'chat error-model' && span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
        );
        expect(nonStreamingErrorSpan!.status).toBe('error');
        expect(nonStreamingErrorSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toBeUndefined();
        expect(nonStreamingErrorSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(nonStreamingErrorSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(nonStreamingErrorSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(nonStreamingErrorSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(nonStreamingErrorSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'error-model',
        });
        expect(nonStreamingErrorSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toEqual({
          type: 'string',
          value: '[{"role":"user","content":"This will fail"}]',
        });

        const streamingChatCompletionSpan = spans.find(
          span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'chatcmpl-stream-123',
        );
        expect(streamingChatCompletionSpan!.name).toBe('chat gpt-4');
        expect(streamingChatCompletionSpan!.status).toBe('ok');
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(streamingChatCompletionSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(streamingChatCompletionSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-4',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE]).toEqual({
          type: 'double',
          value: 0.8,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toEqual({
          type: 'boolean',
          value: true,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toEqual({
          type: 'string',
          value: '[{"role":"user","content":"Tell me about streaming"}]',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]).toEqual({
          type: 'string',
          value: '[{"type":"text","content":"You are a helpful assistant."}]',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toEqual({
          type: 'string',
          value: 'Hello from OpenAI streaming!',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]).toEqual({
          type: 'string',
          value: '["stop"]',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_ID]).toEqual({
          type: 'string',
          value: 'chatcmpl-stream-123',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-4',
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 12,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 18,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 30,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_STREAMING]).toEqual({
          type: 'boolean',
          value: true,
        });

        const streamingResponsesSpan = spans.find(
          span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'resp_stream_456',
        );
        expect(streamingResponsesSpan!.name).toBe('chat gpt-4');
        expect(streamingResponsesSpan!.status).toBe('ok');
        expect(streamingResponsesSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(streamingResponsesSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(streamingResponsesSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-4',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toEqual({
          type: 'boolean',
          value: true,
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toEqual({
          type: 'string',
          value: 'Test streaming responses API',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toEqual({
          type: 'string',
          value: 'Streaming response to: Test streaming responses APITest streaming responses API',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]).toEqual({
          type: 'string',
          value: '["in_progress","completed"]',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_RESPONSE_ID]).toEqual({
          type: 'string',
          value: 'resp_stream_456',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
          type: 'string',
          value: 'gpt-4',
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 6,
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 10,
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 16,
        });
        expect(streamingResponsesSpan!.attributes[GEN_AI_RESPONSE_STREAMING]).toEqual({
          type: 'boolean',
          value: true,
        });

        const streamingErrorSpan = spans.find(
          span => span.name === 'chat error-model' && span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
        );
        expect(streamingErrorSpan!.status).toBe('error');
        expect(streamingErrorSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'chat',
        });
        expect(streamingErrorSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'error-model',
        });
        expect(streamingErrorSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toEqual({
          type: 'boolean',
          value: true,
        });
        expect(streamingErrorSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toEqual({
          type: 'string',
          value: '[{"role":"user","content":"This will fail"}]',
        });
        expect(streamingErrorSpan!.attributes[GEN_AI_PROVIDER_NAME]).toEqual({
          type: 'string',
          value: 'openai',
        });
        expect(streamingErrorSpan!.attributes[SENTRY_OP]).toEqual({
          type: 'string',
          value: 'gen_ai.chat',
        });
        expect(streamingErrorSpan!.attributes[SENTRY_ORIGIN]).toEqual({
          type: 'string',
          value: 'auto.ai.openai',
        });
      });
    },
    {
      additionalDependencies: {
        openai: '6.0.0',
      },
    },
  );

  createEsmAndCjsTests(
    __dirname,
    'scenario-chat.mjs',
    'instrument-with-options.mjs',
    (createRunner, test) => {
      test('creates openai related spans with custom options (v6)', async () => {
        const runner = createRunner();
        const spansPromise = runner.collectStreamedSpansUntilSegment('main');

        await runner.start().completed();

        const allSpans = await spansPromise;
        const spans = allSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.openai');
        expect(spans).toHaveLength(6);
        const chatCompletionSpan = spans.find(
          span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'chatcmpl-mock123',
        );
        expect(chatCompletionSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toBeUndefined();
        expect(chatCompletionSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toMatchObject({
          type: 'string',
          value: expect.any(String),
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]).toMatchObject({
          type: 'string',
          value: expect.any(String),
        });
        expect(chatCompletionSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toMatchObject({
          type: 'string',
          value: expect.any(String),
        });

        const streamingChatCompletionSpan = spans.find(
          span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'chatcmpl-stream-123',
        );
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]).toEqual({
          type: 'boolean',
          value: true,
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toMatchObject({
          type: 'string',
          value: expect.any(String),
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]).toMatchObject({
          type: 'string',
          value: expect.any(String),
        });
        expect(streamingChatCompletionSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toMatchObject({
          type: 'string',
          value: expect.any(String),
        });
      });
    },
    {
      additionalDependencies: {
        openai: '6.0.0',
      },
    },
  );
});
