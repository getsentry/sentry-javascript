import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_SYSTEM_INSTRUCTIONS,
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
