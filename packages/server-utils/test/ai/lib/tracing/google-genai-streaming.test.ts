import { describe, expect, it } from 'vitest';
import type { Span } from '@sentry/core';
import {
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_RESPONSE_TOOL_CALLS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
} from '@sentry/conventions/attributes';
import { addResponseAttributes } from '../../../../src/ai/google-genai/index';
import { instrumentStream } from '../../../../src/ai/google-genai/streaming';
import type { ContentPart, GoogleGenAIResponse } from '../../../../src/ai/google-genai/types';

function createMockSpan(): { span: Span; attributes: Record<string, unknown> } {
  const attributes: Record<string, unknown> = {};
  let isEnded = false;
  const span = {
    isRecording: () => !isEnded,
    spanContext: () => ({ traceId: '0', spanId: '0', traceFlags: 0 }),
    setAttribute: (key: string, value: unknown) => {
      attributes[key] = value;
    },
    setAttributes: (attrs: Record<string, unknown>) => {
      Object.assign(attributes, attrs);
    },
    setStatus: () => {},
    end: () => {
      isEnded = true;
    },
  } as unknown as Span;
  return { span, attributes };
}

// Mirrors the real `@google/genai` response object: `functionCalls` is a getter that reads the
// function-call parts of the first candidate, i.e. the very same parts exposed under
// `candidates[].content.parts`. A chunk therefore surfaces each tool call through both accessors.
function chunkWithParts(parts: ContentPart[], extra: Record<string, unknown> = {}): GoogleGenAIResponse {
  const chunk = {
    candidates: [{ content: { parts, role: 'model' }, index: 0 }],
    ...extra,
  } as Record<string, unknown>;
  Object.defineProperty(chunk, 'functionCalls', {
    enumerable: false,
    get() {
      const calls = parts.map(part => part.functionCall).filter(fc => fc !== undefined);
      return calls.length ? calls : undefined;
    },
  });
  return chunk as GoogleGenAIResponse;
}

async function* streamOf(chunks: GoogleGenAIResponse[]): AsyncGenerator<GoogleGenAIResponse> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

async function drain(stream: AsyncGenerator<GoogleGenAIResponse>): Promise<void> {
  for await (const _ of stream) {
    void _;
  }
}

describe('instrumentStream (google-genai tool calls)', () => {
  it('records exactly one entry per streamed tool call, in the native function-call shape', async () => {
    const { span, attributes } = createMockSpan();

    const functionCall = {
      id: 'call_light_stream_1',
      name: 'controlLight',
      args: { brightness: 0.5, colorTemperature: 'cool' },
    };

    const chunks = [
      chunkWithParts([{ text: 'Let me control the lights for you.' }], { responseId: 'resp-1' }),
      chunkWithParts([{ functionCall }]),
      chunkWithParts([{ text: ' Done!' }], {
        candidates: [{ content: { parts: [{ text: ' Done!' }], role: 'model' }, finishReason: 'STOP', index: 0 }],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 10, totalTokenCount: 22 },
      }),
    ];

    await drain(instrumentStream(streamOf(chunks), span, true));

    const raw = attributes[GEN_AI_RESPONSE_TOOL_CALLS];
    expect(raw).toBeDefined();
    const toolCalls = JSON.parse(raw as string) as Array<Record<string, unknown>>;

    // A single real tool call must yield a single entry (the pre-fix code double-dipped and produced two).
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toEqual(functionCall);
    // No entry should carry the divergent `arguments` shape the duplicate push used to emit.
    expect(toolCalls.every(call => !('arguments' in call))).toBe(true);
  });

  it('records one entry per call when several tool calls arrive across chunks', async () => {
    const { span, attributes } = createMockSpan();

    const first = { id: 'c1', name: 'controlLight', args: { brightness: 0.2 } };
    const second = { id: 'c2', name: 'setColor', args: { color: 'red' } };

    const chunks = [chunkWithParts([{ functionCall: first }]), chunkWithParts([{ functionCall: second }])];

    await drain(instrumentStream(streamOf(chunks), span, true));

    const toolCalls = JSON.parse(attributes[GEN_AI_RESPONSE_TOOL_CALLS] as string) as Array<Record<string, unknown>>;
    expect(toolCalls).toEqual([first, second]);
  });

  it('does not record tool calls when recordOutputs is false', async () => {
    const { span, attributes } = createMockSpan();

    const chunks = [chunkWithParts([{ functionCall: { id: 'c1', name: 'controlLight', args: { brightness: 1 } } }])];

    await drain(instrumentStream(streamOf(chunks), span, false));

    expect(attributes[GEN_AI_RESPONSE_TOOL_CALLS]).toBeUndefined();
  });

  it('non-streaming addResponseAttributes still records one entry per call in the same shape', () => {
    const { span, attributes } = createMockSpan();

    const functionCall = {
      id: 'call_light_control_1',
      name: 'controlLight',
      args: { brightness: 0.3, colorTemperature: 'warm' },
    };
    const response = chunkWithParts([{ text: 'I need to check the light status first.' }, { functionCall }]);

    addResponseAttributes(span, response, true);

    const toolCalls = JSON.parse(attributes[GEN_AI_RESPONSE_TOOL_CALLS] as string) as Array<Record<string, unknown>>;
    expect(toolCalls).toEqual([functionCall]);
  });
});

describe('instrumentStream (google-genai streamed function call arguments)', () => {
  async function recordedToolCalls(chunks: GoogleGenAIResponse[]): Promise<Record<string, unknown>> {
    const { span, attributes } = createMockSpan();
    await drain(instrumentStream(streamOf(chunks), span, true));
    return attributes;
  }

  it('assembles the fragments of one call into a single tool call', async () => {
    const attributes = await recordedToolCalls([
      chunkWithParts([
        {
          functionCall: {
            name: 'controlLight',
            partialArgs: [{ jsonPath: '$.brightness', numberValue: 50 }],
            willContinue: true,
          },
        },
      ]),
      chunkWithParts([
        {
          functionCall: {
            partialArgs: [{ jsonPath: '$.colorTemperature', stringValue: 'wa', willContinue: true }],
            willContinue: true,
          },
        },
      ]),
      chunkWithParts([
        {
          functionCall: {
            partialArgs: [{ jsonPath: '$.colorTemperature', stringValue: 'rm', willContinue: true }],
            willContinue: true,
          },
        },
      ]),
      chunkWithParts([{ functionCall: { partialArgs: [{ jsonPath: '$.colorTemperature' }], willContinue: true } }]),
      chunkWithParts([{ functionCall: {} }]),
    ]);

    expect(JSON.parse(attributes[GEN_AI_RESPONSE_TOOL_CALLS] as string)).toEqual([
      { name: 'controlLight', args: { brightness: 50, colorTemperature: 'warm' } },
    ]);
    expect(JSON.parse(attributes[GEN_AI_OUTPUT_MESSAGES] as string)).toEqual([
      {
        role: 'assistant',
        parts: [{ type: 'tool_call', name: 'controlLight', arguments: '{"brightness":50,"colorTemperature":"warm"}' }],
      },
    ]);
  });

  it('assembles consecutive streamed calls separately', async () => {
    const streamedCall = (location: string): GoogleGenAIResponse[] => [
      chunkWithParts([{ functionCall: { name: 'get_current_weather', willContinue: true } }]),
      chunkWithParts([
        {
          functionCall: {
            partialArgs: [{ jsonPath: '$.location', stringValue: location, willContinue: true }],
            willContinue: true,
          },
        },
      ]),
      chunkWithParts([
        { functionCall: { partialArgs: [{ jsonPath: '$.location', stringValue: '' }], willContinue: true } },
      ]),
      chunkWithParts([{ functionCall: {} }]),
    ];

    const attributes = await recordedToolCalls([...streamedCall('New Delhi'), ...streamedCall('San Francisco')]);

    expect(JSON.parse(attributes[GEN_AI_RESPONSE_TOOL_CALLS] as string)).toEqual([
      { name: 'get_current_weather', args: { location: 'New Delhi' } },
      { name: 'get_current_weather', args: { location: 'San Francisco' } },
    ]);
  });

  it('builds nested objects and arrays from JSON paths', async () => {
    const attributes = await recordedToolCalls([
      chunkWithParts([
        {
          functionCall: {
            id: 'call_1',
            name: 'plan',
            partialArgs: [
              { jsonPath: '$.location.latitude', numberValue: 52.37 },
              { jsonPath: "$['stops'][0].name", stringValue: 'Dam' },
              { jsonPath: '$.stops[1].name', stringValue: 'Vondelpark' },
              { jsonPath: '$.indoor', boolValue: false },
              { jsonPath: '$.notes', nullValue: 'NULL_VALUE' },
            ],
            willContinue: true,
          },
        },
      ]),
      chunkWithParts([{ functionCall: {} }]),
    ]);

    expect(JSON.parse(attributes[GEN_AI_RESPONSE_TOOL_CALLS] as string)).toEqual([
      {
        id: 'call_1',
        name: 'plan',
        args: {
          location: { latitude: 52.37 },
          stops: [{ name: 'Dam' }, { name: 'Vondelpark' }],
          indoor: false,
          notes: null,
        },
      },
    ]);
  });

  it('ignores fragments with unsafe or out-of-range JSON paths', async () => {
    const attributes = await recordedToolCalls([
      chunkWithParts([
        {
          functionCall: {
            name: 'plan',
            partialArgs: [
              { jsonPath: '$.__proto__.polluted', stringValue: 'yes' },
              { jsonPath: '$.constructor.prototype.polluted', stringValue: 'yes' },
              { jsonPath: '$.stops[0]', stringValue: 'Dam' },
              { jsonPath: '$.stops[1000000]', stringValue: 'far away' },
              { jsonPath: 'stops', stringValue: 'no root' },
            ],
          },
        },
      ]),
    ]);

    expect(JSON.parse(attributes[GEN_AI_RESPONSE_TOOL_CALLS] as string)).toEqual([
      { name: 'plan', args: { constructor: { prototype: { polluted: 'yes' } }, stops: ['Dam'] } },
    ]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('records a call whose last fragment never arrived when the stream ends', async () => {
    const attributes = await recordedToolCalls([
      chunkWithParts([{ text: 'Checking.' }]),
      chunkWithParts([
        {
          functionCall: {
            name: 'controlLight',
            partialArgs: [{ jsonPath: '$.brightness', numberValue: 20 }],
            willContinue: true,
          },
        },
      ]),
    ]);

    expect(JSON.parse(attributes[GEN_AI_RESPONSE_TOOL_CALLS] as string)).toEqual([
      { name: 'controlLight', args: { brightness: 20 } },
    ]);
    expect(JSON.parse(attributes[GEN_AI_OUTPUT_MESSAGES] as string)).toEqual([
      {
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Checking.' },
          { type: 'tool_call', name: 'controlLight', arguments: '{"brightness":20}' },
        ],
      },
    ]);
  });
});

describe('google-genai tool-use prompt tokens', () => {
  // Google Search, URL context and code execution results are fed back to the model and counted in
  // `toolUsePromptTokenCount`, apart from `promptTokenCount`; `totalTokenCount` includes both.
  const usageMetadata = {
    promptTokenCount: 100,
    toolUsePromptTokenCount: 40,
    candidatesTokenCount: 20,
    totalTokenCount: 160,
  };

  it('counts them as input tokens on a response', () => {
    const { span, attributes } = createMockSpan();

    addResponseAttributes(span, { usageMetadata } as GoogleGenAIResponse, false);

    expect(attributes[GEN_AI_USAGE_INPUT_TOKENS]).toBe(140);
    expect(attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(20);
    expect(attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toBe(160);
  });

  it('counts them as input tokens on a stream, also when a later chunk only repeats one of the counts', async () => {
    const { span, attributes } = createMockSpan();

    const chunks = [
      chunkWithParts([{ text: 'Hi' }], { usageMetadata: { promptTokenCount: 100, toolUsePromptTokenCount: 40 } }),
      chunkWithParts([{ text: ' there' }], {
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 160 },
      }),
    ];

    await drain(instrumentStream(streamOf(chunks), span, false));

    expect(attributes[GEN_AI_USAGE_INPUT_TOKENS]).toBe(140);
    expect(attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(20);
    expect(attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toBe(160);
  });
});
