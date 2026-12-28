import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GEN_AI_RESPONSE_ID, GEN_AI_USAGE_OUTPUT_TOKENS } from '@sentry/conventions/attributes';
import { getMainCarrier, setCurrentClient, spanToStaticSpanJSON } from '@sentry/core';
import type { Span } from '@sentry/core';
import { instrumentAnthropicAiClient } from '../../../../src/ai/anthropic-ai';
import { getDefaultTestClientOptions, TestClient } from '../../../mocks/client';

describe('instrumentAnthropicAiClient span names', () => {
  beforeEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
  });

  afterEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
  });

  function setupClient(traceLifecycle: 'static' | 'stream'): Span[] {
    const client = new TestClient(
      getDefaultTestClientOptions({
        dsn: 'https://public@dsn.ingest.sentry.io/1337',
        tracesSampleRate: 1,
        traceLifecycle,
      }),
    );
    setCurrentClient(client);
    client.init();

    const endedSpans: Span[] = [];
    client.on('spanEnd', span => endedSpans.push(span));
    return endedSpans;
  }

  function fakeClient(): {
    messages: { create: ReturnType<typeof vi.fn> };
  } {
    return {
      messages: {
        create: vi.fn().mockResolvedValue({ id: 'msg', content: [] }),
      },
    };
  }

  it('names the span `{operation} {model}` when a model is present', async () => {
    const endedSpans = setupClient('stream');
    const client = fakeClient();
    const instrumented = instrumentAnthropicAiClient(client);

    await instrumented.messages.create({
      model: 'claude-3-haiku-20240307',
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(spanToStaticSpanJSON(endedSpans[0]!).description).toBe('chat claude-3-haiku-20240307');
  });

  it('records the response when a client answers a streamed call without a stream', async () => {
    const endedSpans = setupClient('stream');
    const client = fakeClient();
    client.messages.create.mockResolvedValue({
      id: 'msg_1',
      model: 'claude-haiku-4-5',
      content: [],
      usage: { input_tokens: 10, output_tokens: 1 },
    });

    await instrumentAnthropicAiClient(client).messages.create({
      model: 'claude-haiku-4-5',
      messages: [],
      stream: true,
    });

    expect(endedSpans).toHaveLength(1);
    expect(spanToStaticSpanJSON(endedSpans[0]!).data).toMatchObject({
      [GEN_AI_RESPONSE_ID]: 'msg_1',
      [GEN_AI_USAGE_OUTPUT_TOKENS]: 1,
    });
  });

  it('keeps `chat unknown` when the model is missing in static mode', async () => {
    const endedSpans = setupClient('static');
    const client = fakeClient();
    const instrumented = instrumentAnthropicAiClient(client);

    await instrumented.messages.create({
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(spanToStaticSpanJSON(endedSpans[0]!).description).toBe('chat unknown');
  });

  it('uses the operation name when the model is missing and span streaming is enabled', async () => {
    const endedSpans = setupClient('stream');
    const client = fakeClient();
    const instrumented = instrumentAnthropicAiClient(client);

    await instrumented.messages.create({
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(spanToStaticSpanJSON(endedSpans[0]!).description).toBe('chat');
  });

  it('treats an empty-string model as missing', async () => {
    const endedSpans = setupClient('stream');
    const client = fakeClient();
    const instrumented = instrumentAnthropicAiClient(client);

    await instrumented.messages.create({
      model: '',
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(spanToStaticSpanJSON(endedSpans[0]!).description).toBe('chat');
  });
});

describe('instrumentAnthropicAiClient provider name', () => {
  beforeEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
  });

  afterEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
  });

  it.each([
    { name: 'uses the provider name of a platform client', providerName: 'aws.bedrock', expected: 'aws.bedrock' },
    { name: 'falls back to anthropic', providerName: undefined, expected: 'anthropic' },
  ])('$name', async ({ providerName, expected }) => {
    const client = new TestClient(
      getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337', tracesSampleRate: 1 }),
    );
    setCurrentClient(client);
    client.init();
    const endedSpans: Span[] = [];
    client.on('spanEnd', span => endedSpans.push(span));

    const anthropic = {
      _genAIProviderName: providerName,
      messages: { create: vi.fn().mockResolvedValue({ id: 'msg', content: [] }) } as Record<string, unknown>,
    };
    anthropic.messages._client = anthropic;

    await instrumentAnthropicAiClient(anthropic).messages.create({
      model: 'anthropic.claude-3-5-sonnet-20240620-v1:0',
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(spanToStaticSpanJSON(endedSpans[0]!).data['gen_ai.provider.name']).toBe(expected);
  });
});
