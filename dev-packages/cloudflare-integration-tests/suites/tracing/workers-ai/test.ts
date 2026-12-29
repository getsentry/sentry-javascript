import {
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_SDK_NAME,
  SENTRY_SDK_VERSION,
  SENTRY_SEGMENT_ID,
  SENTRY_SEGMENT_NAME,
  SENTRY_TRACE_LIFECYCLE,
  SENTRY_ENVIRONMENT,
  SENTRY_IS_LOCALHOST,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_DECIDE, GEN_AI_EXTRACT } from '@sentry/conventions/op';
import { SDK_VERSION } from '@sentry/core';
import { expect, it } from 'vitest';
import { GEN_AI_REQUEST_STREAM_ATTRIBUTE } from '../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { createRunner } from '../../../runner';
import { getSpanOp, getSpansFromEnvelope } from '../../../spanUtils';

// These tests are not exhaustive because the instrumentation is
// already tested in the core unit tests and we merely want to test
// that the instrumentation does not break in our cloudflare SDK.

it('traces a basic Workers AI text generation request', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const spans = getSpansFromEnvelope(envelope);
      const segmentSpan = spans.find(span => span.is_segment);
      expect(segmentSpan?.name).toBe('GET /');

      const genAiSpans = spans.filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);

      expect(genAiSpans[0]).toEqual(
        expect.objectContaining({
          name: 'chat @cf/meta/llama-3.1-8b-instruct',
          status: 'ok',
          is_segment: false,
          attributes: {
            [SENTRY_ORIGIN]: { value: 'auto.ai.cloudflare.workers_ai', type: 'string' },
            [SENTRY_OP]: { value: 'gen_ai.chat', type: 'string' },
            [GEN_AI_PROVIDER_NAME]: { value: 'cloudflare.workers_ai', type: 'string' },
            [GEN_AI_OPERATION_NAME]: { value: 'chat', type: 'string' },
            [GEN_AI_REQUEST_MODEL]: { value: '@cf/meta/llama-3.1-8b-instruct', type: 'string' },
            [GEN_AI_REQUEST_TEMPERATURE]: { value: 0.7, type: 'double' },
            [GEN_AI_REQUEST_MAX_TOKENS]: { value: 100, type: 'integer' },
            [GEN_AI_USAGE_INPUT_TOKENS]: { value: 12, type: 'integer' },
            [GEN_AI_USAGE_OUTPUT_TOKENS]: { value: 7, type: 'integer' },
            [GEN_AI_USAGE_TOTAL_TOKENS]: { value: 19, type: 'integer' },
            // collect only output messages
            [GEN_AI_OUTPUT_MESSAGES]: {
              type: 'string',
              value: '[{"role":"assistant","parts":[{"type":"text","content":"The capital of France is Paris."}]}]',
            },
            [GEN_AI_RESPONSE_TEXT]: {
              type: 'string',
              value: 'The capital of France is Paris.',
            },
            [SENTRY_IS_LOCALHOST]: { value: true, type: 'boolean' },
            [SENTRY_TRACE_LIFECYCLE]: { value: 'stream', type: 'string' },
            [SENTRY_SEGMENT_NAME]: { value: segmentSpan!.name, type: 'string' },
            [SENTRY_SEGMENT_ID]: { value: segmentSpan!.span_id, type: 'string' },
            [SENTRY_SDK_NAME]: { value: 'sentry.javascript.cloudflare', type: 'string' },
            [SENTRY_SDK_VERSION]: { value: SDK_VERSION, type: 'string' },
            [SENTRY_ENVIRONMENT]: { value: 'production', type: 'string' },
          },
        }),
      );
    })
    .start(signal);
  await runner.makeRequest('get', '/');
  await runner.completed();
});

it('traces a streaming Workers AI text generation request', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const spans = getSpansFromEnvelope(envelope);
      const segmentSpan = spans.find(span => span.is_segment);
      // `/stream` is a raw URL, so the streamed segment name keeps the method only.
      expect(segmentSpan?.name).toBe('GET');
      expect(segmentSpan?.attributes['url.path']).toEqual({ type: 'string', value: '/stream' });

      const genAiSpans = spans.filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);

      expect(genAiSpans[0]).toEqual(
        expect.objectContaining({
          name: 'chat @cf/meta/llama-3.1-8b-instruct',
          status: 'ok',
          is_segment: false,
          attributes: {
            [SENTRY_ORIGIN]: { value: 'auto.ai.cloudflare.workers_ai', type: 'string' },
            [SENTRY_OP]: { value: 'gen_ai.chat', type: 'string' },
            [GEN_AI_PROVIDER_NAME]: { value: 'cloudflare.workers_ai', type: 'string' },
            [GEN_AI_OPERATION_NAME]: { value: 'chat', type: 'string' },
            [GEN_AI_REQUEST_MODEL]: { value: '@cf/meta/llama-3.1-8b-instruct', type: 'string' },
            [GEN_AI_REQUEST_STREAM_ATTRIBUTE]: { value: true, type: 'boolean' },
            [GEN_AI_RESPONSE_STREAMING]: { value: true, type: 'boolean' },
            [GEN_AI_USAGE_INPUT_TOKENS]: { value: 12, type: 'integer' },
            [GEN_AI_USAGE_OUTPUT_TOKENS]: { value: 7, type: 'integer' },
            [GEN_AI_USAGE_TOTAL_TOKENS]: { value: 19, type: 'integer' },
            // collect only output
            [GEN_AI_OUTPUT_MESSAGES]: {
              type: 'string',
              value: '[{"role":"assistant","parts":[{"type":"text","content":"The capital of France is Paris."}]}]',
            },
            [GEN_AI_RESPONSE_TEXT]: {
              type: 'string',
              value: 'The capital of France is Paris.',
            },
            [GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]: { value: expect.any(Number), type: 'double' },
            [SENTRY_IS_LOCALHOST]: { value: true, type: 'boolean' },
            [SENTRY_TRACE_LIFECYCLE]: { value: 'stream', type: 'string' },
            [SENTRY_SEGMENT_NAME]: { value: segmentSpan!.name, type: 'string' },
            [SENTRY_SEGMENT_ID]: { value: segmentSpan!.span_id, type: 'string' },
            [SENTRY_SDK_NAME]: { value: 'sentry.javascript.cloudflare', type: 'string' },
            [SENTRY_SDK_VERSION]: { value: SDK_VERSION, type: 'string' },
            [SENTRY_ENVIRONMENT]: { value: 'production', type: 'string' },
          },
        }),
      );
    })
    .start(signal);
  await runner.makeRequest('get', '/stream');
  await runner.completed();
});

const REASONING_OUTPUT_MESSAGES = [
  {
    role: 'assistant',
    parts: [
      { type: 'reasoning', content: 'The user asks for the weather in Busan.' },
      { type: 'tool_call', id: 'call_1', name: 'get_weather', arguments: '{"city":"Busan"}' },
    ],
  },
];

it('records the reasoning of a Workers AI reasoning model', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const genAiSpans = getSpansFromEnvelope(envelope).filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);

      const outputMessages = genAiSpans[0]?.attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string;
      expect(JSON.parse(outputMessages)).toEqual(REASONING_OUTPUT_MESSAGES);
    })
    .start(signal);
  await runner.makeRequest('get', '/reasoning');
  await runner.completed();
});

it('records streamed reasoning and its first chunk for a Workers AI reasoning model', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const genAiSpans = getSpansFromEnvelope(envelope).filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);

      const attributes = genAiSpans[0]!.attributes;
      expect(JSON.parse(attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string)).toEqual(REASONING_OUTPUT_MESSAGES);
      // The mock pauses 500ms between the reasoning and the tool call.
      expect(attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]?.value).toBeLessThan(0.5);
    })
    .start(signal);
  await runner.makeRequest('get', '/reasoning-stream');
  await runner.completed();
});

it('traces a TypeSafe Jev evaluation like the TypeSafe integration', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const spans = getSpansFromEnvelope(envelope);
      const segmentSpan = spans.find(span => span.is_segment);

      const genAiSpans = spans.filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);

      expect(genAiSpans[0]).toEqual(
        expect.objectContaining({
          name: 'decide typesafe/jev',
          status: 'ok',
          is_segment: false,
          attributes: {
            [SENTRY_ORIGIN]: { value: 'auto.ai.cloudflare.workers_ai', type: 'string' },
            [SENTRY_OP]: { value: GEN_AI_DECIDE, type: 'string' },
            [GEN_AI_PROVIDER_NAME]: { value: 'cloudflare.workers_ai', type: 'string' },
            [GEN_AI_OPERATION_NAME]: { value: 'decide', type: 'string' },
            [GEN_AI_REQUEST_MODEL]: { value: 'typesafe/jev', type: 'string' },
            [GEN_AI_RESPONSE_MODEL]: { value: 'jev-1.13.0', type: 'string' },
            [GEN_AI_USAGE_INPUT_TOKENS]: { value: 426, type: 'integer' },
            [GEN_AI_USAGE_OUTPUT_TOKENS]: { value: 73, type: 'integer' },
            [GEN_AI_USAGE_TOTAL_TOKENS]: { value: 499, type: 'integer' },
            // collect only output messages
            [GEN_AI_OUTPUT_MESSAGES]: {
              type: 'string',
              value: '[{"type":"evaluation","answers":{"is_urgent":{"type":"noul","noul":0.97}}}]',
            },
            [SENTRY_IS_LOCALHOST]: { value: true, type: 'boolean' },
            [SENTRY_TRACE_LIFECYCLE]: { value: 'stream', type: 'string' },
            [SENTRY_SEGMENT_NAME]: { value: segmentSpan!.name, type: 'string' },
            [SENTRY_SEGMENT_ID]: { value: segmentSpan!.span_id, type: 'string' },
            [SENTRY_SDK_NAME]: { value: 'sentry.javascript.cloudflare', type: 'string' },
            [SENTRY_SDK_VERSION]: { value: SDK_VERSION, type: 'string' },
            [SENTRY_ENVIRONMENT]: { value: 'production', type: 'string' },
          },
        }),
      );
    })
    .start(signal);
  await runner.makeRequest('get', '/evaluate');
  await runner.completed();
});

it('traces a Clef evaluation like a TypeSafe Jev evaluation', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const spans = getSpansFromEnvelope(envelope);
      const segmentSpan = spans.find(span => span.is_segment);

      const genAiSpans = spans.filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);

      expect(genAiSpans[0]).toEqual(
        expect.objectContaining({
          name: 'decide @cf/cloudflare/clef',
          status: 'ok',
          is_segment: false,
          attributes: {
            [SENTRY_ORIGIN]: { value: 'auto.ai.cloudflare.workers_ai', type: 'string' },
            [SENTRY_OP]: { value: GEN_AI_DECIDE, type: 'string' },
            [GEN_AI_PROVIDER_NAME]: { value: 'cloudflare.workers_ai', type: 'string' },
            [GEN_AI_OPERATION_NAME]: { value: 'decide', type: 'string' },
            [GEN_AI_REQUEST_MODEL]: { value: '@cf/cloudflare/clef', type: 'string' },
            [GEN_AI_RESPONSE_MODEL]: { value: 'clef', type: 'string' },
            [GEN_AI_USAGE_INPUT_TOKENS]: { value: 412, type: 'integer' },
            [GEN_AI_USAGE_OUTPUT_TOKENS]: { value: 1, type: 'integer' },
            [GEN_AI_USAGE_TOTAL_TOKENS]: { value: 413, type: 'integer' },
            // collect only output messages
            [GEN_AI_OUTPUT_MESSAGES]: {
              type: 'string',
              value: '[{"type":"evaluation","answers":{"urgent":{"type":"noul","noul":0.98}}}]',
            },
            [SENTRY_IS_LOCALHOST]: { value: true, type: 'boolean' },
            [SENTRY_TRACE_LIFECYCLE]: { value: 'stream', type: 'string' },
            [SENTRY_SEGMENT_NAME]: { value: segmentSpan!.name, type: 'string' },
            [SENTRY_SEGMENT_ID]: { value: segmentSpan!.span_id, type: 'string' },
            [SENTRY_SDK_NAME]: { value: 'sentry.javascript.cloudflare', type: 'string' },
            [SENTRY_SDK_VERSION]: { value: SDK_VERSION, type: 'string' },
            [SENTRY_ENVIRONMENT]: { value: 'production', type: 'string' },
          },
        }),
      );
    })
    .start(signal);
  await runner.makeRequest('get', '/evaluate-clef');
  await runner.completed();
});

it('traces a Clairic extraction', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const spans = getSpansFromEnvelope(envelope);
      const segmentSpan = spans.find(span => span.is_segment);

      const genAiSpans = spans.filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);

      expect(genAiSpans[0]).toEqual(
        expect.objectContaining({
          name: 'extract @cf/cloudflare/clairic',
          status: 'ok',
          is_segment: false,
          attributes: {
            [SENTRY_ORIGIN]: { value: 'auto.ai.cloudflare.workers_ai', type: 'string' },
            [SENTRY_OP]: { value: GEN_AI_EXTRACT, type: 'string' },
            [GEN_AI_PROVIDER_NAME]: { value: 'cloudflare.workers_ai', type: 'string' },
            [GEN_AI_OPERATION_NAME]: { value: 'extract', type: 'string' },
            [GEN_AI_REQUEST_MODEL]: { value: '@cf/cloudflare/clairic', type: 'string' },
            [GEN_AI_RESPONSE_MODEL]: { value: 'clairic', type: 'string' },
            [GEN_AI_USAGE_INPUT_TOKENS]: { value: 50, type: 'integer' },
            [GEN_AI_USAGE_OUTPUT_TOKENS]: { value: 4, type: 'integer' },
            [GEN_AI_USAGE_TOTAL_TOKENS]: { value: 54, type: 'integer' },
            // collect only output messages
            [GEN_AI_OUTPUT_MESSAGES]: {
              type: 'string',
              value: JSON.stringify([
                {
                  answers: {
                    invoice_number: { type: 'text', span: [8, 16], confidence: 1, value: 'INV-2291' },
                    total: { type: 'number', confidence: 0.99, value: 1080 },
                  },
                  truncated: false,
                },
              ]),
            },
            [SENTRY_IS_LOCALHOST]: { value: true, type: 'boolean' },
            [SENTRY_TRACE_LIFECYCLE]: { value: 'stream', type: 'string' },
            [SENTRY_SEGMENT_NAME]: { value: segmentSpan!.name, type: 'string' },
            [SENTRY_SEGMENT_ID]: { value: segmentSpan!.span_id, type: 'string' },
            [SENTRY_SDK_NAME]: { value: 'sentry.javascript.cloudflare', type: 'string' },
            [SENTRY_SDK_VERSION]: { value: SDK_VERSION, type: 'string' },
            [SENTRY_ENVIRONMENT]: { value: 'production', type: 'string' },
          },
        }),
      );
    })
    .start(signal);
  await runner.makeRequest('get', '/extract-clairic');
  await runner.completed();
});

// The Workers AI integration deliberately does not call `captureException` itself.
// When a `run` call fails, the error must bubble up out of the fetch handler and be
// reported by the top-level Cloudflare instrumentation instead — so it shows up in
// Sentry exactly once, with the `auto.http.cloudflare` mechanism.
it('bubbles up Workers AI errors to be captured by the top-level handler', async ({ signal }) => {
  const runner = createRunner(__dirname)
    // A failing run still streams its (sampled) spans; we only care about the error event here.
    .ignore('span')
    .expect(envelope => {
      const errorEvent = envelope[1]?.[0]?.[1] as any;

      expect(errorEvent).toEqual(
        expect.objectContaining({
          level: 'error',
          exception: {
            values: [
              expect.objectContaining({
                type: 'Error',
                value: 'Model not found',
                stacktrace: {
                  frames: expect.any(Array),
                },
                mechanism: { type: 'auto.http.cloudflare', handled: false },
              }),
            ],
          },
          request: expect.objectContaining({
            method: 'GET',
            url: expect.any(String),
          }),
        }),
      );
    })
    .start(signal);
  await runner.makeRequest('get', '/error', { expectError: true });
  await runner.completed();
});
