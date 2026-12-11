import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GEN_AI_FUNCTION_ID, GEN_AI_INPUT_MESSAGES, GEN_AI_OUTPUT_MESSAGES } from '@sentry/conventions/attributes';
import { GEN_AI_DECIDE } from '@sentry/conventions/op';
import { getMainCarrier, setCurrentClient, spanToStaticSpanJSON, withActiveSpan } from '@sentry/core';
import type { Span } from '@sentry/core';
import { createSpanFromMessage, enrichSpanOnEnd } from '../../../src/integrations/vercel-ai/vercel-ai-dc-subscriber';
import { getDefaultTestClientOptions, TestClient } from '../../mocks/client';

type Message = Parameters<typeof createSpanFromMessage>[0];

describe('Vercel AI decide spans', () => {
  let endedSpans: Span[];

  beforeEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
    const client = new TestClient(
      getDefaultTestClientOptions({
        dsn: 'https://public@dsn.ingest.sentry.io/1337',
        tracesSampleRate: 1,
      }),
    );
    setCurrentClient(client);
    client.init();
    endedSpans = [];
    client.on('spanEnd', span => endedSpans.push(span));
  });

  afterEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
  });

  function recordDecide(event: Record<string, unknown>, result?: Message['result']): Record<string, unknown> {
    const message = {
      type: 'experimental_decide',
      event: {
        provider: 'gateway',
        modelId: 'typesafe/jev-1.13',
        state: 'I was charged twice and the app keeps crashing',
        questions: {},
        recordInputs: true,
        recordOutputs: true,
        ...event,
      },
      result,
    } satisfies Message;

    const span = createSpanFromMessage(message, {} as Parameters<typeof createSpanFromMessage>[1])!;
    enrichSpanOnEnd(span, message);
    span.end();

    return spanToStaticSpanJSON(endedSpans[0]!).data!;
  }

  function recordedAnswers(provider: string, result: Message['result']): unknown {
    return JSON.parse(recordDecide({ provider }, result)[GEN_AI_OUTPUT_MESSAGES] as string)[0].answers;
  }

  function recordedState(state: unknown): unknown {
    return JSON.parse(recordDecide({ state })[GEN_AI_INPUT_MESSAGES] as string)[0].state;
  }

  it('records the telemetry functionId as the function id', () => {
    expect(recordDecide({ functionId: 'ticket-triage' })[GEN_AI_FUNCTION_ID]).toBe('ticket-triage');
  });

  describe('inside a tool of an agent', () => {
    function recordDecideInTool(event: Record<string, unknown>): Record<string, unknown> {
      const options = {} as Parameters<typeof createSpanFromMessage>[1];
      const agentSpan = createSpanFromMessage(
        { type: 'generateText', event: { callId: 'call-1', functionId: 'support' } },
        options,
      )!;
      const toolSpan = withActiveSpan(agentSpan, () =>
        createSpanFromMessage(
          { type: 'executeTool', event: { callId: 'call-1', toolCall: { toolName: 'triage', input: {} } } },
          options,
        ),
      )!;
      return withActiveSpan(toolSpan, () => recordDecide(event));
    }

    it("records the agent's functionId when the decide call has none", () => {
      expect(recordDecideInTool({})[GEN_AI_FUNCTION_ID]).toBe('support');
    });

    it("keeps the decide call's own functionId", () => {
      expect(recordDecideInTool({ functionId: 'ticket-triage' })[GEN_AI_FUNCTION_ID]).toBe('ticket-triage');
    });
  });

  describe('state', () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    it.each([
      ['a base64 string', 'iVBORw0KGgoAAAANSUhEUg=='],
      ['a Uint8Array', pngBytes],
      ['tagged file data', { type: 'data', data: pngBytes }],
    ])('records file data given as %s as a blob substitute', (_, data) => {
      const state = recordedState([
        { type: 'text', text: 'Is the package damaged?' },
        { type: 'file', mediaType: 'image/png', filename: 'package.png', data },
      ]);

      expect(state).toEqual([
        { type: 'text', text: 'Is the package damaged?' },
        { type: 'file', mediaType: 'image/png', filename: 'package.png', data: '[Blob substitute]' },
      ]);
    });

    it.each([
      ['a URL', new URL('https://cdn.example.com/returns/package.png'), 'https://cdn.example.com/returns/package.png'],
      [
        'an http(s) string',
        'https://cdn.example.com/returns/package.png',
        'https://cdn.example.com/returns/package.png',
      ],
      [
        'a tagged URL',
        { type: 'url', url: new URL('https://cdn.example.com/returns/package.png') },
        { type: 'url', url: 'https://cdn.example.com/returns/package.png' },
      ],
      [
        'a provider reference',
        { type: 'reference', reference: { openai: 'file-8Kq2' } },
        { type: 'reference', reference: { openai: 'file-8Kq2' } },
      ],
      [
        'inline text',
        { type: 'text', text: 'Carrier note: box crushed' },
        { type: 'text', text: 'Carrier note: box crushed' },
      ],
    ])('keeps file data given as %s', (_, data, recorded) => {
      const state = recordedState([{ type: 'file', mediaType: 'image/png', data }]);

      expect(state).toEqual([{ type: 'file', mediaType: 'image/png', data: recorded }]);
    });

    it.each([
      ['a string', 'The box arrived crushed on one corner.'],
      ['a JSON object', { ticket: 'SUP-4821', body: 'The box arrived crushed on one corner.' }],
      ['a JSON part shaped like a file part', [{ type: 'json', value: { type: 'file', data: 'not a file' } }]],
    ])('records %s unchanged', (_, input) => {
      expect(recordedState(input)).toEqual(input);
    });
  });

  // `ai` 7.0.128 renamed the channel event from `experimental_evaluate` to `experimental_decide`.
  it.each(['experimental_evaluate', 'experimental_decide'] as const)('creates a decide span for `%s`', type => {
    const message = {
      type,
      event: {
        provider: 'gateway',
        modelId: 'typesafe-ai/jev',
        state: 'I want a refund',
        questions: { wantsRefund: { type: 'boolean', instructions: 'Is a refund requested?' } },
        recordInputs: true,
        recordOutputs: true,
      },
      result: { answers: { wantsRefund: { type: 'boolean', probability: 0.99 } } },
    } satisfies Message;

    const span = createSpanFromMessage(message, {} as Parameters<typeof createSpanFromMessage>[1])!;
    expect(span).toBeDefined();
    enrichSpanOnEnd(span, message);
    span.end();

    const json = spanToStaticSpanJSON(endedSpans[0]!);
    expect(json.description).toBe('decide typesafe-ai/jev');
    expect(json.op).toBe(GEN_AI_DECIDE);
    expect(JSON.parse(json.data?.[GEN_AI_OUTPUT_MESSAGES] as string)).toEqual([
      { type: 'evaluation', answers: { wantsRefund: { type: 'boolean', probability: 0.99 } } },
    ]);
  });

  it.each(['typesafe', 'openai'])('restores answer confidence from `providerMetadata.%s`', provider => {
    const answers = recordedAnswers(provider, {
      answers: { department: { type: 'choice', choice: 'billing' } },
      providerMetadata: { [provider]: { confidence: { department: 0.91 } } },
    });

    expect(answers).toEqual({ department: { type: 'choice', choice: 'billing', confidence: 0.91 } });
  });

  describe('OpenRouter evaluation models', () => {
    it('restores choice confidence from `providerMetadata.openrouter.answers`', () => {
      const answers = recordedAnswers('openrouter', {
        answers: {
          department: { type: 'choice', choice: 'billing', probabilities: { billing: 0.82, technical: 0.18 } },
          wantsRefund: { type: 'boolean', probability: 0.97 },
        },
        providerMetadata: {
          openrouter: { provider: 'TypeSafe', answers: { department: { confidence: 0.64 }, wantsRefund: {} } },
        },
      });

      expect(answers).toEqual({
        department: {
          type: 'choice',
          choice: 'billing',
          probabilities: { billing: 0.82, technical: 0.18 },
          confidence: 0.64,
        },
        wantsRefund: { type: 'boolean', probability: 0.97 },
      });
    });

    it('restores score confidence and legend from `providerMetadata.openrouter.answers`', () => {
      const legend = { '0': 'Not urgent', '1': 'Handle today', '2': 'Page on-call' };

      const answers = recordedAnswers('openrouter', {
        answers: { urgency: { type: 'score', score: 1.8, probabilities: { '0': 0, '1': 0.2, '2': 0.8 } } },
        providerMetadata: { openrouter: { answers: { urgency: { confidence: 0.31, legend } } } },
      });

      expect(answers).toEqual({
        urgency: {
          type: 'score',
          score: 1.8,
          probabilities: { '0': 0, '1': 0.2, '2': 0.8 },
          confidence: 0.31,
          legend,
        },
      });
    });

    it.each([
      ['no provider metadata', undefined],
      ['no `answers` entry', { openrouter: { provider: 'TypeSafe', usage: { cost: 0.0004 } } }],
      ['no entry for the question', { openrouter: { answers: { department: { confidence: 0.64 } } } }],
    ])('leaves answers unchanged with %s', (_, providerMetadata) => {
      const answers = recordedAnswers('openrouter', {
        answers: { urgency: { type: 'score', score: 1.8 } },
        providerMetadata,
      });

      expect(answers).toEqual({ urgency: { type: 'score', score: 1.8 } });
    });

    it('keeps confidence and legend already on the answer', () => {
      const answers = recordedAnswers('openrouter', {
        answers: { urgency: { type: 'score', score: 1.8, confidence: 0.9, legend: { '2': 'Page on-call' } } },
        providerMetadata: {
          openrouter: { answers: { urgency: { confidence: 0.31, legend: { '2': 'Escalate' } } } },
        },
      });

      expect(answers).toEqual({
        urgency: { type: 'score', score: 1.8, confidence: 0.9, legend: { '2': 'Page on-call' } },
      });
    });
  });
});
