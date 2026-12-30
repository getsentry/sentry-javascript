import { describe, expect, it } from 'vitest';
import {
  getMessagesAttributes,
  getProviderName,
  mapAnthropicErrorToStatusMessage,
  messagesFromParams,
} from '../../../../src/ai/anthropic-ai/utils';

describe('anthropic-ai-utils', () => {
  describe('getProviderName', () => {
    it('reads the provider name of the client that owns the resource', () => {
      expect(getProviderName({ _client: { _genAIProviderName: 'aws.bedrock' } })).toBe('aws.bedrock');
    });

    it.each([
      undefined,
      null,
      {},
      { _client: {} },
      { _client: { _genAIProviderName: '' } },
      { _client: { _genAIProviderName: 1 } },
    ])('falls back to anthropic for %j', resource => {
      expect(getProviderName(resource)).toBe('anthropic');
    });
  });

  describe('mapAnthropicErrorToStatusMessage', () => {
    it('maps known Anthropic error types to SpanStatusType values', () => {
      expect(mapAnthropicErrorToStatusMessage('invalid_request_error')).toBe('invalid_argument');
      expect(mapAnthropicErrorToStatusMessage('authentication_error')).toBe('unauthenticated');
      expect(mapAnthropicErrorToStatusMessage('permission_error')).toBe('permission_denied');
      expect(mapAnthropicErrorToStatusMessage('not_found_error')).toBe('not_found');
      expect(mapAnthropicErrorToStatusMessage('request_too_large')).toBe('failed_precondition');
      expect(mapAnthropicErrorToStatusMessage('rate_limit_error')).toBe('resource_exhausted');
      expect(mapAnthropicErrorToStatusMessage('api_error')).toBe('internal_error');
      expect(mapAnthropicErrorToStatusMessage('overloaded_error')).toBe('unavailable');
    });

    it('falls back to internal_error for unknown error types', () => {
      expect(mapAnthropicErrorToStatusMessage('some_new_error')).toBe('internal_error');
    });

    it('falls back to internal_error for undefined', () => {
      expect(mapAnthropicErrorToStatusMessage(undefined)).toBe('internal_error');
    });
  });

  describe('messagesFromParams', () => {
    it('looks to params.input ahead of params.messages', () => {
      expect(
        messagesFromParams({
          input: [{ role: 'user', content: 'input' }],
          messages: [{ role: 'user', content: 'hello' }],
        }),
      ).toStrictEqual([{ role: 'user', content: 'input' }]);
    });

    it('wraps non-array messages in a list', () => {
      expect(messagesFromParams({ messages: { role: 'user', content: 'hello' } })).toStrictEqual([
        { role: 'user', content: 'hello' },
      ]);
    });
  });

  describe('getMessagesAttributes', () => {
    it('records the system parameter as system instructions, apart from the input messages', () => {
      expect(
        getMessagesAttributes({
          messages: [{ role: 'user', content: 'hello' }],
          system: [
            { type: 'text', text: 'Be brief.' },
            { type: 'text', text: 'Be kind.', cache_control: { type: 'ephemeral' } },
          ],
        }),
      ).toStrictEqual({
        'gen_ai.system_instructions': '[{"type":"text","content":"Be brief.\\nBe kind."}]',
        'gen_ai.input.messages': '[{"role":"user","content":"hello"}]',
      });
    });

    it('ignores empty messages', () => {
      expect(getMessagesAttributes({ messages: [] })).toStrictEqual({});
    });
  });
});
