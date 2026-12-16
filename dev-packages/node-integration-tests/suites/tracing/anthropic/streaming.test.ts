import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_RESPONSE_TOOL_CALLS,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_REQUEST_STREAM_ATTRIBUTE } from '../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

describe('Anthropic integration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario-stream.mjs', 'instrument.mjs', (createRunner, test) => {
    test('streams produce spans with token usage and metadata (PII false)', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(3);
            const requestStreamSpans = spans.filter(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(requestStreamSpans).toHaveLength(2);
            for (const span of requestStreamSpans) {
              expect(span.name).toBe('chat claude-3-haiku-20240307');
              expect(span.status).toBe('ok');
              expect(span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE].value).toBe(true);
              expect(span.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
              expect(span.attributes[GEN_AI_RESPONSE_ID].value).toBe('msg_stream_1');
            }

            const detailedStreamSpan = requestStreamSpans.find(
              span => span.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value === '["end_turn"]',
            );
            expect(detailedStreamSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(detailedStreamSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
            expect(detailedStreamSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
            expect(detailedStreamSpan!.attributes[GEN_AI_RESPONSE_MODEL].value).toBe('claude-3-haiku-20240307');
            expect(detailedStreamSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
            expect(detailedStreamSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
            expect(detailedStreamSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);

            const messagesStreamSpan = spans.find(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(messagesStreamSpan!.name).toBe('chat claude-3-haiku-20240307');
            expect(messagesStreamSpan!.status).toBe('ok');
            expect(messagesStreamSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(messagesStreamSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
            expect(messagesStreamSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_MODEL].value).toBe('claude-3-haiku-20240307');
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_ID].value).toBe('msg_stream_1');
            expect(messagesStreamSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
            expect(messagesStreamSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
            expect(messagesStreamSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-stream.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('streams record response text when PII true', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(3);
            const requestStreamSpans = spans.filter(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(requestStreamSpans).toHaveLength(2);
            for (const span of requestStreamSpans) {
              expect(span.name).toBe('chat claude-3-haiku-20240307');
              expect(span.status).toBe('ok');
              expect(span.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
              expect(span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE].value).toBe(true);
              expect(span.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('Hello from stream!');
            }

            const messagesStreamSpan = spans.find(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(messagesStreamSpan!.name).toBe('chat claude-3-haiku-20240307');
            expect(messagesStreamSpan!.status).toBe('ok');
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('Hello from stream!');
          },
        })
        .start()
        .completed();
    });
  });

  // Instrumenting the client must not hide its own methods from an outer wrapper (e.g. another
  // library instrumenting the same client). `messages.stream()` delegates to `create` through
  // `this`, so if our instrumentation rebinds `this` away from the client, that internal call is
  // never observed by the wrapper. Regression test for the deep-proxy `this` rebinding.
  createEsmAndCjsTests(__dirname, 'scenario-outer-wrapper.mjs', 'instrument.mjs', (createRunner, test) => {
    test('does not hide the client methods from an outer wrapper when stream() delegates internally', async () => {
      await createRunner()
        .ignore('span')
        .expect({ event: { message: 'third-party wrapper observed messages.create' } })
        .start()
        .completed();
    });
  });

  // The stream dedup must only suppress the helper's own internal `create` delegation, not a
  // separate `create` a user makes from a stream event handler (which runs while the streaming
  // helper span is still the active span). Regression test for over-suppression.
  createEsmAndCjsTests(__dirname, 'scenario-stream-nested-create.mjs', 'instrument.mjs', (createRunner, test) => {
    test('traces a create() invoked from a stream event handler (dedup does not over-suppress)', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            const nestedSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_nested');
            expect(nestedSpan.attributes[SENTRY_OP].value).toBe('gen_ai.chat');

            // The helper's own internal `create` delegation must be deduped: exactly one span
            // for the streamed response, not a duplicate child span.
            const streamingSpans = spans.filter(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream_1');
            expect(streamingSpans).toHaveLength(1);
          },
        })
        .start()
        .completed();
    });
  });

  // Streaming tool calls + available tools (PII true)
  createEsmAndCjsTests(__dirname, 'scenario-stream-tools.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('streaming sets available tools and tool calls with PII', async () => {
      const EXPECTED_TOOLS_JSON =
        '[{"name":"weather","description":"Get weather","input_schema":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}]';
      const EXPECTED_TOOL_CALLS_JSON =
        '[{"type":"tool_use","id":"tool_weather_2","name":"weather","input":{"city":"Paris"}}]';
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(2);
            for (const span of spans) {
              expect(span.name).toBe('chat claude-3-haiku-20240307');
              expect(span.status).toBe('ok');
              expect(span.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
              expect(span.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
              expect(span.attributes[GEN_AI_RESPONSE_FINISH_REASONS].value).toBe('["tool_use"]');
              expect(span.attributes[GEN_AI_TOOL_DEFINITIONS].value).toBe(EXPECTED_TOOLS_JSON);
              expect(span.attributes[GEN_AI_RESPONSE_TOOL_CALLS].value).toBe(EXPECTED_TOOL_CALLS_JSON);
            }

            // messages.create({ stream: true }) carries the request stream param; messages.stream() does not.
            const createStreamSpan = spans.find(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(createStreamSpan).toBeDefined();
            const messagesStreamSpan = spans.find(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(messagesStreamSpan).toBeDefined();
          },
        })
        .start()
        .completed();
    });
  });
});
