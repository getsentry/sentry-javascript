import type { Event, SerializedStreamedSpanContainer } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_RESPONSE_TOOL_CALLS,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_REQUEST_STREAM_ATTRIBUTE } from '../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

const EXPECTED_STREAM_EVENT_HANDLER_MESSAGE = {
  message: 'stream event from user-added event listener captured',
};

describe('Anthropic integration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario-call-site.mjs', 'instrument.mjs', (createRunner, test) => {
    test('records where in the app each request was made', async () => {
      await createRunner()
        .expect({
          span: container => {
            const callSites = container.items
              .filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic')
              .map(span => ({
                function: span.attributes['code.function.name']?.value,
                file: span.attributes['code.file.path']?.value,
                line: span.attributes['code.line.number']?.value,
              }))
              .sort((a, b) => String(a.function).localeCompare(String(b.function)));
            // The stream is consumed in `consumeStream`, but the request was made in `startClaudeStream`.
            expect(callSites).toEqual([
              {
                function: 'askClaude',
                file: expect.stringMatching(/scenario-call-site\.[cm]js$/),
                line: expect.any(Number),
              },
              {
                function: 'startClaudeStream',
                file: expect.stringMatching(/scenario-call-site\.[cm]js$/),
                line: expect.any(Number),
              },
            ]);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-with-response.mjs', 'instrument.mjs', (createRunner, test) => {
    test('preserves .withResponse() and .asResponse() for non-streaming and streaming', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(5);
            const nonStreamingSpans = spans.filter(
              span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_withresponse',
            );
            expect(nonStreamingSpans).toHaveLength(1);
            for (const span of nonStreamingSpans) {
              expect(span.name).toBe('chat claude-3-haiku-20240307');
              expect(span.status).toBe('ok');
              expect(span.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
              expect(span.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
            }

            const streamingSpan = spans.find(
              span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream_withresponse',
            );
            expect(streamingSpan!.name).toBe('chat claude-3-haiku-20240307');
            expect(streamingSpan!.status).toBe('ok');
            expect(streamingSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);

            const rawResponseSpans = spans.filter(span => span.attributes[GEN_AI_RESPONSE_ID] === undefined);
            expect(rawResponseSpans).toHaveLength(3);
            for (const span of rawResponseSpans) {
              expect(span.name).toBe(`chat ${span.attributes[GEN_AI_REQUEST_MODEL].value}`);
              expect(span.status).toBe('ok');
              expect(span.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
              expect(span.attributes[GEN_AI_RESPONSE_MODEL]).toBeUndefined();
            }
            expect(rawResponseSpans.map(span => span.attributes[GEN_AI_REQUEST_MODEL].value)).toEqual([
              'claude-3-haiku-20240307',
              'claude-3-haiku-20240307',
              'claude-3-haiku-20240307',
            ]);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test('creates anthropic related spans with genAI recording disabled', async () => {
      let receivedEvent: Event | undefined;
      let receivedSpans: SerializedStreamedSpanContainer['items'] = [];

      const runner = createRunner().unordered();

      await runner
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            receivedSpans = container.items;
          },
        })
        .expect({
          event: event => {
            receivedEvent = event;
          },
        })
        .start()
        .completed();

      expect(receivedEvent).toMatchObject({ event_id: expect.any(String), ...EXPECTED_STREAM_EVENT_HANDLER_MESSAGE });

      const spans = receivedSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
      expect(spans).toHaveLength(3);
      const completionSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_mock123');
      expect(completionSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(completionSpan!.status).toBe('ok');

      const errorSpan = spans.find(span => span.name === 'chat error-model');
      expect(errorSpan!.status).toBe('error');

      const streamingSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream123');
      expect(streamingSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(streamingSpan!.status).toBe('ok');
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]?.value).toEqual(expect.any(Number));
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('creates anthropic related spans with genAI recording enabled', async () => {
      let receivedEvent: Event | undefined;
      let receivedSpans: SerializedStreamedSpanContainer['items'] = [];

      const runner = createRunner().unordered();

      await runner
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            receivedSpans = container.items;
          },
        })
        .expect({
          event: event => {
            receivedEvent = event;
          },
        })
        .start()
        .completed();

      expect(receivedEvent).toMatchObject({ event_id: expect.any(String), ...EXPECTED_STREAM_EVENT_HANDLER_MESSAGE });

      const spans = receivedSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
      expect(spans).toHaveLength(3);
      const completionSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_mock123');
      expect(completionSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(completionSpan!.status).toBe('ok');
      expect(completionSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
      expect(completionSpan!.attributes[GEN_AI_REQUEST_MAX_TOKENS].value).toBe(100);
      expect(completionSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
      expect(completionSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE].value).toBe(0.7);
      expect(completionSpan!.attributes[GEN_AI_RESPONSE_MODEL].value).toBe('claude-3-haiku-20240307');
      expect(completionSpan!.attributes[GEN_AI_RESPONSE_ID].value).toBe('msg_mock123');
      expect(completionSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('Hello from Anthropic mock!');
      expect(completionSpan!.attributes[GEN_AI_INPUT_MESSAGES].value).toBe(
        '[{"role":"user","content":"What is the capital of France?"}]',
      );
      expect(completionSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
      expect(completionSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
      expect(completionSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
      expect(completionSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);
      expect(completionSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
      expect(completionSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.anthropic');

      const errorSpan = spans.find(
        span => span.attributes[GEN_AI_INPUT_MESSAGES]?.value === '[{"role":"user","content":"This will fail"}]',
      );
      expect(errorSpan!.name).toBe('chat error-model');
      expect(errorSpan!.status).toBe('error');
      expect(errorSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('error-model');

      // TODO: messages.stream() should produce its own distinct gen_ai span, but it
      // currently does not (pre-existing bug). Once fixed, add an additional indexed span assertion.
      const streamingSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream123');
      expect(streamingSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(streamingSpan!.status).toBe('ok');
      expect(streamingSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
      expect(streamingSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
      expect(streamingSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE].value).toBe(true);
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('Hello from stream!');
      expect(streamingSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
      expect(streamingSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
      expect(streamingSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument-with-options.mjs', (createRunner, test) => {
    test('creates anthropic related spans with custom options', async () => {
      let receivedEvent: Event | undefined;
      let receivedSpans: SerializedStreamedSpanContainer['items'] = [];

      const runner = createRunner().unordered();

      await runner
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            receivedSpans = container.items;
          },
        })
        .expect({
          event: event => {
            receivedEvent = event;
          },
        })
        .start()
        .completed();

      expect(receivedEvent).toMatchObject({ event_id: expect.any(String), ...EXPECTED_STREAM_EVENT_HANDLER_MESSAGE });

      const spans = receivedSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
      expect(spans).toHaveLength(3);
      const completionSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_mock123');
      expect(completionSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(completionSpan!.status).toBe('ok');
      expect(completionSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
      expect(completionSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toBeDefined();
      expect(completionSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toBeDefined();

      const errorSpan = spans.find(span => span.name === 'chat error-model');
      expect(errorSpan!.status).toBe('error');
      expect(errorSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');

      const streamingSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream123');
      expect(streamingSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(streamingSpan!.status).toBe('ok');
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
    });
  });

  // Non-streaming tool calls + available tools (PII true)
  createEsmAndCjsTests(__dirname, 'scenario-tools.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('non-streaming sets available tools and tool calls with PII', async () => {
      const EXPECTED_TOOLS_JSON =
        '[{"name":"weather","description":"Get the weather by city","input_schema":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}]';
      const EXPECTED_TOOL_CALLS_JSON =
        '[{"type":"tool_use","id":"tool_weather_1","name":"weather","input":{"city":"Paris"}}]';
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(1);
            const [firstSpan] = spans;

            // [0] messages.create with tools — available tools + tool calls recorded with PII
            expect(firstSpan!.name).toBe('chat claude-3-haiku-20240307');
            expect(firstSpan!.status).toBe('ok');
            expect(firstSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
            expect(firstSpan!.attributes[GEN_AI_TOOL_DEFINITIONS].value).toBe(EXPECTED_TOOLS_JSON);
            expect(firstSpan!.attributes[GEN_AI_RESPONSE_TOOL_CALLS].value).toBe(EXPECTED_TOOL_CALLS_JSON);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario-system-instructions.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('extracts system instructions from messages', async () => {
        const expectedInstructions = JSON.stringify([{ type: 'text', content: 'You are a helpful assistant' }]);
        await createRunner()
          .expect({
            span: container => {
              expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic',
              );
              expect(spans).toHaveLength(1);
              const [firstSpan] = spans;

              // [0] messages.create — system instructions extracted into dedicated attribute
              expect(firstSpan!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS].value).toBe(expectedInstructions);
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
    'instrument-with-recording-functions.mjs',
    (createRunner, test) => {
      test('decides content recording per call when the options are functions', async () => {
        await createRunner()
          .expect({
            span: container => {
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic',
              );
              const recordedById = Object.fromEntries(
                spans.map(span => [
                  span.attributes[GEN_AI_RESPONSE_ID]?.value,
                  {
                    inputs: GEN_AI_INPUT_MESSAGES in span.attributes,
                    outputs: GEN_AI_RESPONSE_TEXT in span.attributes,
                  },
                ]),
              );
              expect(recordedById).toEqual({
                msg_public: { inputs: true, outputs: true },
                msg_private: { inputs: false, outputs: false },
                'msg_public-stream': { inputs: true, outputs: false },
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
      test('runs the span hooks at start in the caller context and at end with the response', async () => {
        await createRunner()
          .expect({
            span: container => {
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic',
              );
              const hooksByKey = Object.fromEntries(
                spans.map(span => [
                  span.attributes[GEN_AI_RESPONSE_ID]?.value,
                  [span.attributes['test.start']?.value, span.attributes['test.end']?.value],
                ]),
              );
              expect(hooksByKey).toEqual({
                msg_public: ['public:public', 'msg_public'],
                msg_private: ['private:private', 'msg_private'],
                // A `stream: true` call has no single response object, and its tag changes only after the call started.
                'msg_public-stream': ['public:private', 'no response'],
              });
            },
          })
          .start()
          .completed();
      });
    },
  );
});
