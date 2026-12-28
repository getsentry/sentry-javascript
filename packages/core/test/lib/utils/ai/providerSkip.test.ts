import { beforeEach, describe, expect, it } from 'vitest';
import { clearAiProviderSkips, shouldSkipAiProviderWrapping, skipAiProviderWrapping } from '../../../../src/index';

const OPENAI_INTEGRATION_NAME = 'OpenAI';
const ANTHROPIC_AI_INTEGRATION_NAME = 'Anthropic_AI';
const GOOGLE_GENAI_INTEGRATION_NAME = 'Google_GenAI';

describe('AI Provider Skip', () => {
  beforeEach(() => {
    clearAiProviderSkips();
  });

  describe('skipAiProviderWrapping', () => {
    it('marks a single provider to be skipped', () => {
      skipAiProviderWrapping([OPENAI_INTEGRATION_NAME]);
      expect(shouldSkipAiProviderWrapping(OPENAI_INTEGRATION_NAME)).toBe(true);
      expect(shouldSkipAiProviderWrapping(ANTHROPIC_AI_INTEGRATION_NAME)).toBe(false);
    });

    it('marks multiple providers to be skipped', () => {
      skipAiProviderWrapping([OPENAI_INTEGRATION_NAME, ANTHROPIC_AI_INTEGRATION_NAME]);
      expect(shouldSkipAiProviderWrapping(OPENAI_INTEGRATION_NAME)).toBe(true);
      expect(shouldSkipAiProviderWrapping(ANTHROPIC_AI_INTEGRATION_NAME)).toBe(true);
      expect(shouldSkipAiProviderWrapping(GOOGLE_GENAI_INTEGRATION_NAME)).toBe(false);
    });

    it('is idempotent - can mark same provider multiple times', () => {
      skipAiProviderWrapping([OPENAI_INTEGRATION_NAME]);
      skipAiProviderWrapping([OPENAI_INTEGRATION_NAME]);
      skipAiProviderWrapping([OPENAI_INTEGRATION_NAME]);
      expect(shouldSkipAiProviderWrapping(OPENAI_INTEGRATION_NAME)).toBe(true);
    });
  });

  describe('shouldSkipAiProviderWrapping', () => {
    it('returns false for unmarked providers', () => {
      expect(shouldSkipAiProviderWrapping(OPENAI_INTEGRATION_NAME)).toBe(false);
      expect(shouldSkipAiProviderWrapping(ANTHROPIC_AI_INTEGRATION_NAME)).toBe(false);
      expect(shouldSkipAiProviderWrapping(GOOGLE_GENAI_INTEGRATION_NAME)).toBe(false);
    });

    it('returns true after marking provider to be skipped', () => {
      skipAiProviderWrapping([ANTHROPIC_AI_INTEGRATION_NAME]);
      expect(shouldSkipAiProviderWrapping(ANTHROPIC_AI_INTEGRATION_NAME)).toBe(true);
    });
  });

  describe('clearAiProviderSkips', () => {
    it('clears all skip registrations', () => {
      skipAiProviderWrapping([OPENAI_INTEGRATION_NAME, ANTHROPIC_AI_INTEGRATION_NAME]);
      expect(shouldSkipAiProviderWrapping(OPENAI_INTEGRATION_NAME)).toBe(true);
      expect(shouldSkipAiProviderWrapping(ANTHROPIC_AI_INTEGRATION_NAME)).toBe(true);

      clearAiProviderSkips();

      expect(shouldSkipAiProviderWrapping(OPENAI_INTEGRATION_NAME)).toBe(false);
      expect(shouldSkipAiProviderWrapping(ANTHROPIC_AI_INTEGRATION_NAME)).toBe(false);
    });

    it('can be called multiple times safely', () => {
      skipAiProviderWrapping([OPENAI_INTEGRATION_NAME]);
      clearAiProviderSkips();
      clearAiProviderSkips();
      clearAiProviderSkips();
      expect(shouldSkipAiProviderWrapping(OPENAI_INTEGRATION_NAME)).toBe(false);
    });
  });
});
