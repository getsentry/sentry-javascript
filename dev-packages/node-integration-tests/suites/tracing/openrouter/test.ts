import type { SerializedStreamedSpan } from '@sentry/core';
import {
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
  GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT, GEN_AI_DECIDE, GEN_AI_EMBEDDINGS } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmTests } from '../../../utils/runner';

const ORIGIN = 'auto.ai.openrouter';

function getOpenRouterSpans(spans: SerializedStreamedSpan[]): Record<string, SerializedStreamedSpan> {
  const openRouterSpans = spans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === ORIGIN);
  return Object.fromEntries(openRouterSpans.map(span => [span.attributes[GEN_AI_REQUEST_MODEL]?.value, span]));
}

function getAttributeValues(span: SerializedStreamedSpan | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(span?.attributes ?? {}).map(([key, { value }]) => [key, value]));
}

// ESM-only: `@openrouter/sdk` ships no CJS build.
describe('OpenRouter integration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test('creates spans for chat completions, without inputs and outputs by default', async () => {
      // The mock server's request spans join the trace, and the end of one can flush the trace before `main` ends.
      const runner = createRunner();
      const spansPromise = runner.collectStreamedSpansUntilSegment('main');

      await runner.start().completed();

      const spans = getOpenRouterSpans(await spansPromise);

      expect(Object.keys(spans).sort()).toEqual([
        'error/model',
        'openai/gpt-4o-mini',
        'openai/gpt-audio',
        'openai/gpt-beta-responses',
        'openai/gpt-byok',
        'openai/gpt-decide',
        'openai/gpt-responses',
        'openai/gpt-responses-error',
        'openai/gpt-responses-failed',
        'openai/gpt-responses-stream',
        'openai/gpt-signature',
        'openai/gpt-stream',
        'openai/gpt-stream-error',
        'openai/multimodal-embedding',
        'openai/text-embedding-3-small',
      ]);

      const chatSpan = spans['openai/gpt-4o-mini'];
      expect(chatSpan!.name).toBe('chat openai/gpt-4o-mini');
      expect(chatSpan!.status).toBe('ok');
      expect(getAttributeValues(chatSpan)).toMatchObject({
        [SENTRY_OP]: GEN_AI_CHAT,
        [GEN_AI_OPERATION_NAME]: 'chat',
        [GEN_AI_PROVIDER_NAME]: 'openrouter',
        [GEN_AI_REQUEST_TEMPERATURE]: 0.7,
        [GEN_AI_REQUEST_MAX_TOKENS]: 100,
        [GEN_AI_RESPONSE_ID]: 'gen-openai-gpt-4o-mini',
        [GEN_AI_RESPONSE_MODEL]: 'openai/gpt-4o-mini',
        [GEN_AI_RESPONSE_FINISH_REASONS]: '["tool_calls"]',
        [GEN_AI_USAGE_INPUT_TOKENS]: 20,
        [GEN_AI_USAGE_OUTPUT_TOKENS]: 10,
        [GEN_AI_USAGE_TOTAL_TOKENS]: 30,
        [GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]: 5,
        [GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS]: 3,
        [GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]: 4,
        [GEN_AI_COST_TOTAL_TOKENS]: 0.5,
      });
      expect(chatSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
      expect(chatSpan!.attributes[GEN_AI_TOOL_DEFINITIONS]).toBeUndefined();
      expect(chatSpan!.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();

      // With the user's own provider key, `cost` is only the OpenRouter fee.
      expect(spans['openai/gpt-byok']!.attributes[GEN_AI_COST_TOTAL_TOKENS]?.value).toBe(0.75);

      expect(spans['error/model']!.status).toBe('error');

      const streamSpan = spans['openai/gpt-stream'];
      expect(streamSpan!.name).toBe('chat openai/gpt-stream');
      expect(streamSpan!.status).toBe('ok');
      expect(getAttributeValues(streamSpan)).toMatchObject({
        [GEN_AI_RESPONSE_STREAMING]: true,
        [GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]: expect.any(Number),
        [GEN_AI_RESPONSE_ID]: 'gen-openai-gpt-stream',
        [GEN_AI_RESPONSE_MODEL]: 'openai/gpt-stream',
        [GEN_AI_RESPONSE_FINISH_REASONS]: '["tool_calls"]',
        [GEN_AI_USAGE_INPUT_TOKENS]: 20,
        [GEN_AI_USAGE_OUTPUT_TOKENS]: 10,
        [GEN_AI_USAGE_TOTAL_TOKENS]: 30,
        [GEN_AI_COST_TOTAL_TOKENS]: 0.5,
      });
      expect(streamSpan!.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();

      // The SDK does not throw for an error chunk; the stream just ends.
      const failedStreamSpan = spans['openai/gpt-stream-error'];
      expect(failedStreamSpan!.status).toBe('error');
      // Its only output was reasoning, which counts as the first chunk.
      expect(failedStreamSpan!.attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]?.value).toEqual(expect.any(Number));
      expect(spans['openai/gpt-audio']!.attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]?.value).toEqual(
        expect.any(Number),
      );
      // A reasoning signature alone is not output.
      expect(spans['openai/gpt-signature']!.attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]).toBeUndefined();

      const responsesSpan = spans['openai/gpt-responses'];
      expect(responsesSpan!.name).toBe('chat openai/gpt-responses');
      expect(responsesSpan!.status).toBe('ok');
      expect(getAttributeValues(responsesSpan)).toMatchObject({
        [SENTRY_OP]: GEN_AI_CHAT,
        [GEN_AI_OPERATION_NAME]: 'chat',
        [GEN_AI_REQUEST_MAX_TOKENS]: 100,
        [GEN_AI_RESPONSE_ID]: 'resp-openai-gpt-responses',
        [GEN_AI_RESPONSE_MODEL]: 'openai/gpt-responses',
        [GEN_AI_RESPONSE_FINISH_REASONS]: '["completed"]',
        [GEN_AI_USAGE_INPUT_TOKENS]: 12,
        [GEN_AI_USAGE_OUTPUT_TOKENS]: 8,
        [GEN_AI_USAGE_TOTAL_TOKENS]: 20,
        [GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]: 2,
        [GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]: 3,
        [GEN_AI_COST_TOTAL_TOKENS]: 0.2,
      });
      expect(responsesSpan!.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
      expect(spans['openai/gpt-beta-responses']!.attributes[GEN_AI_RESPONSE_ID]?.value).toBe(
        'resp-openai-gpt-beta-responses',
      );

      const responsesStreamSpan = spans['openai/gpt-responses-stream'];
      expect(responsesStreamSpan!.status).toBe('ok');
      expect(getAttributeValues(responsesStreamSpan)).toMatchObject({
        [GEN_AI_RESPONSE_STREAMING]: true,
        [GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]: expect.any(Number),
        [GEN_AI_RESPONSE_ID]: 'resp-openai-gpt-responses-stream',
        [GEN_AI_RESPONSE_FINISH_REASONS]: '["completed"]',
        [GEN_AI_USAGE_TOTAL_TOKENS]: 20,
        [GEN_AI_COST_TOTAL_TOKENS]: 0.2,
      });

      const failedResponsesSpan = spans['openai/gpt-responses-failed'];
      expect(failedResponsesSpan!.status).toBe('error');
      expect(failedResponsesSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value).toBe('["failed"]');

      // An `error` event ends the stream before its last event, so the response never reached a status.
      const erroredResponsesSpan = spans['openai/gpt-responses-error'];
      expect(erroredResponsesSpan!.status).toBe('error');
      expect(erroredResponsesSpan!.attributes[GEN_AI_RESPONSE_ID]?.value).toBe('resp-openai-gpt-responses-error');
      expect(erroredResponsesSpan!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]).toBeUndefined();

      const embeddingsSpan = spans['openai/text-embedding-3-small'];
      expect(embeddingsSpan!.name).toBe('embeddings openai/text-embedding-3-small');
      expect(embeddingsSpan!.status).toBe('ok');
      expect(getAttributeValues(embeddingsSpan)).toMatchObject({
        [SENTRY_OP]: GEN_AI_EMBEDDINGS,
        [GEN_AI_OPERATION_NAME]: 'embeddings',
        'gen_ai.request.dimensions': 3,
        'gen_ai.request.encoding_format': 'float',
        [GEN_AI_RESPONSE_ID]: 'emb-1',
        [GEN_AI_USAGE_INPUT_TOKENS]: 9,
        [GEN_AI_USAGE_TOTAL_TOKENS]: 9,
        [GEN_AI_COST_TOTAL_TOKENS]: 0.01,
      });
      expect(embeddingsSpan!.attributes[GEN_AI_EMBEDDINGS_INPUT]).toBeUndefined();

      const decideSpan = spans['openai/gpt-decide'];
      expect(decideSpan!.name).toBe('decide openai/gpt-decide');
      expect(decideSpan!.status).toBe('ok');
      expect(getAttributeValues(decideSpan)).toMatchObject({
        [SENTRY_OP]: GEN_AI_DECIDE,
        [GEN_AI_OPERATION_NAME]: 'decide',
        [GEN_AI_RESPONSE_ID]: 'dec-1',
        [GEN_AI_USAGE_INPUT_TOKENS]: 40,
        [GEN_AI_USAGE_OUTPUT_TOKENS]: 2,
        [GEN_AI_COST_TOTAL_TOKENS]: 0.03,
      });
      expect(decideSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
      expect(decideSpan!.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();
    });
  });

  createEsmTests(__dirname, 'scenario.mjs', 'instrument-with-options.mjs', (createRunner, test) => {
    test('records inputs and outputs and runs the span hooks when the integration options ask for it', async () => {
      const runner = createRunner();
      const spansPromise = runner.collectStreamedSpansUntilSegment('main');

      await runner.start().completed();

      const spans = getOpenRouterSpans(await spansPromise);
      const chatSpan = spans['openai/gpt-4o-mini'];

      expect(chatSpan!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]).toBeUndefined();
      expect(getAttributeValues(chatSpan)).toMatchObject({
        [GEN_AI_INPUT_MESSAGES]:
          '[{"role":"system","content":"You are a helpful assistant."},{"role":"user","content":"What is the weather in Paris?"}]',
        [GEN_AI_TOOL_DEFINITIONS]: expect.stringContaining('get_weather'),
        [GEN_AI_OUTPUT_MESSAGES]: JSON.stringify([
          {
            role: 'assistant',
            parts: [
              { type: 'text', content: 'Let me check the weather.' },
              { type: 'tool_call', id: 'call_1', name: 'get_weather', arguments: '{"city":"Paris"}' },
            ],
          },
        ]),
        'test.start': 'openai/gpt-4o-mini',
        'test.end': 'gen-openai-gpt-4o-mini',
      });
      expect(spans['error/model']!.attributes['test.end']?.value).toBe('error');

      expect(spans['openai/gpt-stream']!.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(
        JSON.stringify([
          {
            role: 'assistant',
            parts: [
              { type: 'text', content: 'Let me check the weather.' },
              { type: 'tool_call', id: 'call_1', name: 'get_weather', arguments: '{"city":"Paris"}' },
            ],
          },
        ]),
      );
      // Audio output is recorded by modality only, without its data or transcript.
      expect(spans['openai/gpt-audio']!.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(
        JSON.stringify([{ role: 'assistant', parts: [{ type: 'blob', modality: 'audio' }] }]),
      );
      expect(spans['openai/gpt-stream']!.attributes['test.end']?.value).toBe('no response');
      expect(spans['openai/gpt-stream-error']!.attributes['test.end']?.value).toBe('error');

      const responsesOutputMessages = JSON.stringify([
        {
          role: 'assistant',
          parts: [
            { type: 'text', content: 'Let me check the weather.' },
            { type: 'tool_call', id: 'call_1', name: 'get_weather', arguments: '{"city":"Paris"}' },
          ],
        },
      ]);
      expect(getAttributeValues(spans['openai/gpt-responses'])).toMatchObject({
        [GEN_AI_SYSTEM_INSTRUCTIONS]: '[{"type":"text","content":"You are a helpful assistant."}]',
        [GEN_AI_INPUT_MESSAGES]:
          '[{"role":"user","parts":[{"type":"text","content":"What is the weather in Paris?"}]}]',
        [GEN_AI_TOOL_DEFINITIONS]: expect.stringContaining('get_weather'),
        [GEN_AI_OUTPUT_MESSAGES]: responsesOutputMessages,
        'test.end': 'resp-openai-gpt-responses',
      });
      expect(spans['openai/gpt-responses-stream']!.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(
        responsesOutputMessages,
      );
      expect(spans['openai/gpt-responses-failed']!.attributes['test.end']?.value).toBe('error');

      // The output that arrived before the `error` event.
      expect(getAttributeValues(spans['openai/gpt-responses-error'])).toMatchObject({
        [GEN_AI_OUTPUT_MESSAGES]: JSON.stringify([
          {
            role: 'assistant',
            parts: [
              { type: 'reasoning', content: 'Look it up.' },
              { type: 'text', content: 'Let me check, but I cannot.' },
              { type: 'tool_call', id: 'call_1', name: 'get_weather', arguments: '{"city":"Paris"}' },
              { type: 'tool_call', id: 'call_2', name: 'run_query', arguments: 'weather Paris' },
            ],
          },
        ]),
        'test.end': 'error',
      });

      expect(getAttributeValues(spans['openai/gpt-beta-responses'])).toMatchObject({
        [GEN_AI_SYSTEM_INSTRUCTIONS]: '[{"type":"text","content":"You are a helpful assistant."}]',
        [GEN_AI_INPUT_MESSAGES]: JSON.stringify([
          { role: 'system', parts: [{ type: 'text', content: 'Answer in one sentence.' }] },
          { role: 'user', parts: [{ type: 'text', content: 'What is the weather in Paris?' }] },
          {
            role: 'assistant',
            parts: [{ type: 'tool_call', id: 'call_1', name: 'get_weather', arguments: '{"city":"Paris"}' }],
          },
          {
            role: 'tool',
            parts: [
              {
                type: 'tool_call_response',
                id: 'call_1',
                result: [
                  { type: 'text', content: 'Sunny, 25°C' },
                  { type: 'blob', modality: 'image', mime_type: 'image/png' },
                ],
              },
            ],
          },
          {
            role: 'assistant',
            parts: [{ type: 'text', content: 'Check the photo.' }, { type: 'openrouter.encrypted_content' }],
          },
          {
            role: 'user',
            parts: [
              { type: 'text', content: 'And in this photo?' },
              { type: 'blob', modality: 'image', mime_type: 'image/png' },
            ],
          },
        ]),
        [GEN_AI_RESPONSE_FINISH_REASONS]: '["max_output_tokens"]',
        [GEN_AI_OUTPUT_MESSAGES]: JSON.stringify([
          {
            role: 'assistant',
            parts: [
              { type: 'reasoning', content: 'The user wants the weather.' },
              { type: 'tool_call', id: 'call_2', name: 'run_query', arguments: 'weather Paris' },
              { type: 'openrouter.web_search_call', id: 'ws_1', status: 'completed' },
              { type: 'openrouter.browser_use', action: 'screenshot', id: 'bu_1', status: 'completed' },
              { type: 'blob', modality: 'image' },
              {
                type: 'openrouter.image_generation',
                error: 'Blocked by the content policy',
                id: 'ig_2',
                status: 'failed',
              },
              { type: 'openrouter.future_tool_call', id: 'ft_1', details: { label: 'Paris' } },
              { type: 'uri', modality: 'image', uri: 'https://example.com/sunny.png' },
              { type: 'text', content: 'I cannot share the weather.' },
            ],
          },
        ]),
      });

      // Embeddings input is not a message, so it has an attribute of its own.
      const embeddingsSpan = spans['openai/text-embedding-3-small'];
      expect(embeddingsSpan!.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value).toBe('["Paris is sunny.","Berlin is rainy."]');
      expect(embeddingsSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toBeUndefined();
      // Inline media is recorded by its type only.
      expect(spans['openai/multimodal-embedding']!.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value).toBe(
        JSON.stringify([
          {
            content: [
              { type: 'text', text: 'A sunny day in Paris' },
              { type: 'blob', modality: 'image', mime_type: 'image/png' },
            ],
          },
        ]),
      );

      const decideSpan = spans['openai/gpt-decide'];
      expect(JSON.parse(decideSpan!.attributes[GEN_AI_INPUT_MESSAGES]?.value as string)).toEqual([
        {
          type: 'evaluation',
          state: 'The forecast for Paris says 25°C and clear skies all week.',
          questions: {
            sunny: { type: 'noul', instructions: 'Will it be sunny in Paris?' },
            season: { type: 'choice', criteria: { summer: 'June to August', winter: 'December to February' } },
          },
        },
      ]);
      expect(JSON.parse(decideSpan!.attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string)).toEqual([
        {
          type: 'evaluation',
          answers: {
            sunny: { type: 'noul', noul: 0.92, confidence: 0.9 },
            season: { type: 'choice', choice: 'summer', probabilities: { summer: 0.8, winter: 0.2 } },
          },
        },
      ]);
    });
  });

  // `systemOne`, the top-level `decisions` and the `AlphaDecisions` class are only in newer SDK versions.
  createEsmTests(
    __dirname,
    'scenario-decisions.mjs',
    'instrument-with-options.mjs',
    (createRunner, test) => {
      test('creates decide spans for every decisions API', async () => {
        const runner = createRunner();
        const spansPromise = runner.collectStreamedSpansUntilSegment('main');

        await runner.start().completed();

        const spans = getOpenRouterSpans(await spansPromise);
        expect(Object.keys(spans).sort()).toEqual([
          'openai/gpt-decide',
          'openai/gpt-decide-alpha',
          'openai/gpt-system-one',
        ]);
        for (const [model, span] of Object.entries(spans)) {
          expect(span.attributes[SENTRY_OP]?.value).toBe(GEN_AI_DECIDE);
          expect(JSON.parse(span.attributes[GEN_AI_INPUT_MESSAGES]?.value as string)).toEqual([
            {
              type: 'evaluation',
              state: {
                takenAt: '2026-06-21T08:00:00.000Z',
                photos: [
                  { type: 'text', text: 'The sky over Paris this morning:' },
                  { type: 'blob', modality: 'image', mime_type: 'image/png' },
                ],
              },
              questions: {
                sunny: {
                  type: 'noul',
                  instructions: [
                    { type: 'text', text: 'Is it as sunny as here?' },
                    { type: 'uri', modality: 'image', uri: 'https://example.com/sunny.png' },
                  ],
                },
                ...(model === 'openai/gpt-decide' && {
                  highs: {
                    type: 'extract_forecast',
                    criteria: { horizon: 2, interval: 'day', min: -20, max: 50, null_threshold: 0.5 },
                  },
                }),
              },
            },
          ]);
          expect(JSON.parse(span.attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string)).toEqual([
            {
              type: 'evaluation',
              answers: {
                sunny: {
                  type: 'noul',
                  noul: 0.92,
                  evidence: [
                    {
                      text: 'clear sky',
                      start: 0,
                      end: 9,
                      score: 0.8,
                      sources: [],
                      native_sources: [{ message: 0, block: null }],
                    },
                  ],
                },
                brightness: {
                  type: 'score',
                  score: 1,
                  legend: { 1: { type: 'blob', modality: 'image', mime_type: 'image/png' } },
                },
                ...(model === 'openai/gpt-decide' && {
                  highs: {
                    type: 'extract_forecast',
                    value: [24, 26],
                    p_null: 0.05,
                    spell_confidence: 0.9,
                    steps: [{ value: 24, p_above: 0.3, p_below: 0.6 }],
                  },
                }),
              },
            },
          ]);
          expect(span.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(40);
        }
      });
    },
    { additionalDependencies: { '@openrouter/sdk': '1.5.276' } },
  );
});
