import { describe, expect, it, vi } from 'vitest';
import { messagesFromParams, setTokenUsageFromMeta } from '../../../src/tracing/cohere/utils';
import type { Span } from '../../../src/types/span';

describe('cohere utils', () => {
  describe('messagesFromParams', () => {
    it('returns v2 messages array when present', () => {
      const params = {
        model: 'command-r-plus',
        messages: [
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi there!' },
        ],
      };
      expect(messagesFromParams(params)).toStrictEqual(params.messages);
    });

    it('builds v1 message from message string and chatHistory', () => {
      const params = {
        model: 'command-r',
        message: 'What is the capital of France?',
        chatHistory: [{ role: 'USER', message: 'Hi' }],
      };
      expect(messagesFromParams(params)).toStrictEqual([
        { role: 'USER', message: 'Hi' },
        { role: 'USER', message: 'What is the capital of France?' },
      ]);
    });

    it('handles v1 message with no chatHistory', () => {
      const params = { message: 'Hello', model: 'command-r' };
      expect(messagesFromParams(params)).toStrictEqual([{ role: 'USER', message: 'Hello' }]);
    });

    it('returns empty array when no message params present', () => {
      expect(messagesFromParams({ model: 'command-r' })).toStrictEqual([]);
    });
  });

  describe('setTokenUsageFromMeta', () => {
    function makeSpan(): { span: Span; attrs: Record<string, unknown> } {
      const attrs: Record<string, unknown> = {};
      const span = {
        setAttribute: vi.fn((key: string, value: unknown) => { attrs[key] = value; }),
        setAttributes: vi.fn((a: Record<string, unknown>) => Object.assign(attrs, a)),
      } as unknown as Span;
      return { span, attrs };
    }

    it('sets input and output tokens from billed_units (v2)', () => {
      const { span, attrs } = makeSpan();
      setTokenUsageFromMeta(span, {
        meta: { billed_units: { input_tokens: 42, output_tokens: 17 } },
      } as Parameters<typeof setTokenUsageFromMeta>[1]);
      expect(attrs['gen_ai.usage.input_tokens']).toBe(42);
      expect(attrs['gen_ai.usage.output_tokens']).toBe(17);
    });

    it('sets tokens from meta.tokens (v1)', () => {
      const { span, attrs } = makeSpan();
      setTokenUsageFromMeta(span, {
        meta: { tokens: { input_tokens: 10, output_tokens: 5 } },
      } as Parameters<typeof setTokenUsageFromMeta>[1]);
      expect(attrs['gen_ai.usage.input_tokens']).toBe(10);
      expect(attrs['gen_ai.usage.output_tokens']).toBe(5);
    });

    it('does nothing when no meta is present', () => {
      const { span, attrs } = makeSpan();
      setTokenUsageFromMeta(span, {} as Parameters<typeof setTokenUsageFromMeta>[1]);
      expect(Object.keys(attrs)).toHaveLength(0);
    });

    it('prefers billed_units over tokens when both are present', () => {
      const { span, attrs } = makeSpan();
      setTokenUsageFromMeta(span, {
        meta: {
          billed_units: { input_tokens: 100 },
          tokens: { input_tokens: 999 },
        },
      } as Parameters<typeof setTokenUsageFromMeta>[1]);
      // billed_units takes precedence
      expect(attrs['gen_ai.usage.input_tokens']).toBe(100);
    });
  });
});
