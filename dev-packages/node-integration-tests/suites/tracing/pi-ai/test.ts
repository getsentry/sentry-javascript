import type { SerializedStreamedSpan } from '@sentry/core';
import {
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT } from '@sentry/conventions/op';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../utils';
import { cleanupChildProcesses, createEsmTests } from '../../../utils/runner';

/** The chat spans under `rootSpanId`, in request order, with what every pi-ai request reports. */
function chatSpans(spans: SerializedStreamedSpan[], rootSpanId: string): SerializedStreamedSpan[] {
  const chats = spans
    .filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_CHAT)
    .sort((a, b) => a.start_timestamp - b.start_timestamp);
  for (const chat of chats) {
    expect(chat.parent_span_id).toBe(rootSpanId);
    expect(chat.attributes[SENTRY_ORIGIN]?.value).toBe('auto.ai.pi_ai');
    expect(chat.attributes[GEN_AI_OPERATION_NAME]?.value).toBe('chat');
    expect(chat.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBeGreaterThan(0);
    expect(chat.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBeGreaterThan(0);
  }
  return chats;
}

// `@earendil-works/pi-ai` declares `engines.node >= 22.19`.
describe.runIf(supports({ min: 22 }))('pi-ai integration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  // `@earendil-works/pi-ai` is ESM-only, so there is no CJS variant of this scenario to run.
  createEsmTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test('traces the requests sent through a `Models` collection', async () => {
      await createRunner()
        .unordered()
        .expect({
          span: container => {
            const spans = container.items;
            const root = spans.find(span => span.is_segment)!;
            expect(root.name).toBe('pi-ai-test');

            // One span per request: `complete` awaits a `stream` of its own, and no provider SDK
            // reports the request a second time.
            const chats = chatSpans(spans, root.span_id);
            expect(chats.map(chat => chat.name)).toEqual(['chat faux-model', 'chat faux-model']);

            const [toolCall, answer] = chats;
            expect(toolCall!.attributes[GEN_AI_PROVIDER_NAME]?.value).toBe('faux');
            expect(toolCall!.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('faux-model');
            expect(toolCall!.attributes[GEN_AI_RESPONSE_STREAMING]?.value).toBe(true);
            expect(toolCall!.attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]?.value).toBeGreaterThan(0);
            expect(toolCall!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]?.value).toBe('You are a weather assistant.');
            expect(toolCall!.attributes[GEN_AI_TOOL_DEFINITIONS]?.value).toContain('get_weather');
            expect(toolCall!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value).toBe('["tool_call"]');
            expect(JSON.parse(String(toolCall!.attributes[GEN_AI_INPUT_MESSAGES]?.value))).toEqual([
              { role: 'user', parts: [{ type: 'text', content: 'What is the weather in Berlin?' }] },
            ]);
            expect(JSON.parse(String(toolCall!.attributes[GEN_AI_OUTPUT_MESSAGES]?.value))).toEqual([
              {
                role: 'assistant',
                parts: [{ type: 'tool_call', id: 'call_1', name: 'get_weather', arguments: '{"city":"Berlin"}' }],
              },
            ]);

            expect(answer!.attributes[GEN_AI_RESPONSE_STREAMING]).toBeUndefined();
            expect(answer!.attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]).toBeUndefined();
            expect(answer!.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value).toBe('["stop"]');
            expect(
              JSON.parse(String(answer!.attributes[GEN_AI_INPUT_MESSAGES]?.value)).map(
                (message: { role: string }) => message.role,
              ),
            ).toEqual(['user', 'assistant', 'tool']);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmTests(__dirname, 'scenario-provider-sdk.mjs', 'instrument.mjs', (createRunner, test) => {
    test('reports requests through a provider SDK or an API module once, and leaves direct SDK calls alone', async () => {
      await createRunner()
        .unordered()
        .expect({
          span: container => {
            const spans = container.items.filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_CHAT);
            const namesFrom = (origin: string): (string | undefined)[] =>
              spans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === origin).map(span => span.name);

            expect(namesFrom('auto.ai.pi_ai')).toEqual([
              'chat pi-model',
              'chat pi-model',
              'chat pi-model',
              'chat pi-model',
            ]);
            expect(namesFrom('auto.ai.openai')).toEqual(['chat direct-model', 'chat direct-model']);
            expect(spans).toHaveLength(6);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmTests(__dirname, 'scenario-bedrock.mjs', 'instrument.mjs', (createRunner, test) => {
    test('reports a Bedrock request once, as the chat span of pi-ai', async () => {
      await createRunner()
        .unordered()
        .expect({
          span: container => {
            const chats = container.items.filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_CHAT);
            expect(chats.map(span => [span.name, span.attributes[SENTRY_ORIGIN]?.value])).toEqual([
              ['chat pi-bedrock-model', 'auto.ai.pi_ai'],
            ]);

            // The AWS SDK call that pi-ai makes keeps its plain client span, under the chat span.
            const awsCall = container.items.find(span => span.name === 'BedrockRuntime.ConverseStream');
            expect(awsCall?.attributes[SENTRY_OP]?.value).toBe('rpc');
            expect(awsCall?.attributes[SENTRY_ORIGIN]?.value).toBe('auto.rpc.aws_sdk');
            expect(awsCall?.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toBeUndefined();
            expect(awsCall?.parent_span_id).toBe(chats[0]?.span_id);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmTests(__dirname, 'scenario-compat.mjs', 'instrument.mjs', (createRunner, test) => {
    // `compat` loads pi-ai's model catalog with `import ... with { type: 'json' }`. Deno 2.8 drops
    // the import attributes once any module hook is registered and compiles the JSON as JavaScript,
    // which Deno 2.9 fixed. The SDK registers one for its runtime instrumentation.
    test.runIf(supports({ runtimes: ['node', 'bun'] }))(
      'traces the requests sent through the standalone functions',
      async () => {
        await createRunner()
          .unordered()
          .expect({
            span: container => {
              const root = container.items.find(span => span.is_segment)!;
              const [completed, streamed] = chatSpans(container.items, root.span_id);
              expect([completed!.name, streamed!.name]).toEqual(['chat compat-model', 'chat compat-model']);

              expect(completed!.attributes[GEN_AI_PROVIDER_NAME]?.value).toBe('compat-faux');
              expect(completed!.attributes[GEN_AI_RESPONSE_STREAMING]).toBeUndefined();
              expect(streamed!.attributes[GEN_AI_RESPONSE_STREAMING]?.value).toBe(true);
              expect(streamed!.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toContain('Goodbye.');
            },
          })
          .start()
          .completed();
      },
    );
  });

  createEsmTests(
    __dirname,
    'scenario-recording-functions.mjs',
    'instrument-with-recording-functions.mjs',
    (createRunner, test) => {
      test('decides content recording per request when the options are functions', async () => {
        await createRunner()
          .expect({
            span: container => {
              const recorded = container.items
                .filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.pi_ai')
                .sort((a, b) => a.start_timestamp - b.start_timestamp)
                .map(({ attributes }) => [
                  attributes[GEN_AI_RESPONSE_STREAMING]?.value === true,
                  GEN_AI_INPUT_MESSAGES in attributes,
                  GEN_AI_OUTPUT_MESSAGES in attributes,
                ]);
              // [streaming, inputs, outputs]
              expect(recorded).toEqual([
                [false, true, true],
                [false, false, false],
                [true, true, false],
              ]);
            },
          })
          .start()
          .completed();
      });
    },
  );

  createEsmTests(
    __dirname,
    'scenario-recording-functions.mjs',
    'instrument-with-span-hooks.mjs',
    (createRunner, test) => {
      test('runs the span hooks at start in the caller context and at end with the message', async () => {
        await createRunner()
          .expect({
            span: container => {
              const hooks = container.items
                .filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.pi_ai')
                .sort((a, b) => a.start_timestamp - b.start_timestamp)
                .map(({ attributes }) => [attributes['test.start']?.value, attributes['test.end']?.value]);
              expect(hooks).toEqual([
                ['public:public', 'assistant:stop'],
                ['private:private', 'assistant:stop'],
                // The stream starts before its scope's tag changes.
                ['public:private', 'assistant:stop'],
              ]);
            },
          })
          .start()
          .completed();
      });
    },
  );

  createEsmTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('traces the requests sent through a `Models` collection on 0.80.1', async () => {
        await createRunner()
          .expect({
            span: container => {
              const root = container.items.find(span => span.is_segment)!;
              const chats = chatSpans(container.items, root.span_id);
              expect(chats.map(chat => chat.name)).toEqual(['chat faux-model', 'chat faux-model']);
            },
          })
          .start()
          .completed();
      });
    },
    { additionalDependencies: { '@earendil-works/pi-ai': '0.80.1' } },
  );
});
