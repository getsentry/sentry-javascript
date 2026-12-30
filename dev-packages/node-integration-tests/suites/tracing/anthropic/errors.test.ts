import type { Event } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_RESPONSE_TOOL_CALLS,
  SENTRY_CANCELLATION_REASON,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_REQUEST_STREAM_ATTRIBUTE } from '../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

describe('Anthropic integration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  // Additional error scenarios - Streaming errors
  createEsmAndCjsTests(__dirname, 'scenario-stream-errors.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('handles streaming errors correctly', async () => {
      await createRunner()
        // Stream errors surface via the MessageStream `error` event; attaching that listener stops it
        // being raised as an unhandled rejection, so the instrumentation captures it. This test only
        // asserts the spans.
        .ignore('event')
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(4);
            const createInitErrorSpan = spans.find(
              span =>
                span.attributes[GEN_AI_REQUEST_MODEL]?.value === 'error-stream-init' &&
                span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(createInitErrorSpan!.name).toBe('chat error-stream-init');
            expect(createInitErrorSpan!.status).toBe('error');

            const streamInitErrorSpan = spans.find(
              span =>
                span.attributes[GEN_AI_REQUEST_MODEL]?.value === 'error-stream-init' &&
                span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(streamInitErrorSpan!.name).toBe('chat error-stream-init');
            expect(streamInitErrorSpan!.status).toBe('error');

            const createMidwayErrorSpan = spans.find(
              span =>
                span.attributes[GEN_AI_REQUEST_MODEL]?.value === 'error-stream-midway' &&
                span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(createMidwayErrorSpan!.name).toBe('chat error-stream-midway');
            expect(createMidwayErrorSpan!.status).toBe('error');
            expect(createMidwayErrorSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
            expect(createMidwayErrorSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('This stream will ');

            const streamMidwayErrorSpan = spans.find(
              span =>
                span.attributes[GEN_AI_REQUEST_MODEL]?.value === 'error-stream-midway' &&
                span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(streamMidwayErrorSpan!.name).toBe('chat error-stream-midway');
            expect(streamMidwayErrorSpan!.status).toBe('error');
            expect(streamMidwayErrorSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('This stream will ');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-stream-abort.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('sends messages.stream() spans that were aborted', async () => {
      await createRunner()
        .ignore('event')
        .expect({
          span: container => {
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(2);

            const beforeResponseSpan = spans.find(span => span.name === 'chat abort-before-response');
            expect(beforeResponseSpan!.status).toBe('ok');

            const midwaySpan = spans.find(span => span.name === 'chat abort-midway');
            expect(midwaySpan!.status).toBe('ok');
            expect(midwaySpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
            expect(midwaySpan!.attributes[GEN_AI_RESPONSE_ID].value).toBe('msg_abort_midway_1');
            expect(midwaySpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('This stream will ');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-errors.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('handles tool errors correctly', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(2);
            const invalidFormatSpan = spans.find(span => span.name === 'chat invalid-format');
            expect(invalidFormatSpan!.status).toBe('error');
            expect(invalidFormatSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('invalid-format');
            expect(invalidFormatSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');

            const toolSuccessSpan = spans.find(span => span.name === 'chat claude-3-haiku-20240307');
            expect(toolSuccessSpan!.status).toBe('ok');
            expect(toolSuccessSpan!.attributes[GEN_AI_RESPONSE_TOOL_CALLS].value).toContain('tool_ok_1');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-response-error.mjs', 'instrument.mjs', (createRunner, test) => {
    test('captures error-shaped responses returned as data', async () => {
      let receivedEvent: Event | undefined;

      await createRunner()
        // The API returns the error as data on a 200 response, never as a thrown error to the caller,
        // so the instrumentation intentionally captures it as an event.
        .unordered()
        .expect({
          event: event => {
            receivedEvent = event;
          },
        })
        .expect({
          span: container => {
            const segment = container.items.find(span => span.is_segment && span.name === 'main');
            expect(segment).toBeDefined();
          },
        })
        .start()
        .completed();

      expect(receivedEvent).toMatchObject({
        event_id: expect.any(String),
        exception: {
          values: [
            {
              value: 'Overloaded',
              mechanism: { type: 'auto.ai.anthropic.anthropic_error', handled: false },
            },
          ],
        },
      });
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-abort.mjs', 'instrument.mjs', (createRunner, test) => {
    test('ends a call the caller aborts as cancelled, but a timeout as an error', async () => {
      await createRunner()
        .unordered()
        .expect({
          span: container => {
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(8);
            const statusByModel = Object.fromEntries(
              spans.map(span => [span.attributes[GEN_AI_REQUEST_MODEL]?.value, span.status]),
            );
            expect(statusByModel).toEqual({
              'abort-before-stream': 'ok',
              'abort-non-streaming': 'ok',
              'timeout-before-stream': 'error',
              'timeout-non-streaming': 'error',
              'abort-mid-stream': 'ok',
              'signal-timeout-mid-stream': 'error',
              'stream-helper-abort': 'ok',
              'stream-helper-signal-timeout': 'error',
            });
            const cancelledModels = spans
              .filter(span => span.attributes[SENTRY_CANCELLATION_REASON]?.value === 'cancelled')
              .map(span => span.attributes[GEN_AI_REQUEST_MODEL]?.value);
            expect(cancelledModels.sort()).toEqual([
              'abort-before-stream',
              'abort-mid-stream',
              'abort-non-streaming',
              'stream-helper-abort',
            ]);
          },
        })
        .start()
        .completed();
    });
  });
});
