import { describe, expect, it } from 'vitest';
import { replaceExports } from '../../../src/utils/exports';

class OpenAI {}
class WrappedOpenAI {}

describe('replaceExports', () => {
  it('replaces a named export', () => {
    const moduleExports: Record<string, unknown> = { OpenAI };

    replaceExports(moduleExports, 'OpenAI', WrappedOpenAI);

    expect(moduleExports).toEqual({ OpenAI: WrappedOpenAI });
  });

  it('replaces the default export when it points to the original', () => {
    const moduleExports: Record<string, unknown> = { OpenAI, default: OpenAI };

    replaceExports(moduleExports, 'OpenAI', WrappedOpenAI);

    expect(moduleExports).toEqual({ OpenAI: WrappedOpenAI, default: WrappedOpenAI });
  });

  it('keeps a default export that points to something else', () => {
    class Anthropic {}
    const moduleExports: Record<string, unknown> = { OpenAI, default: Anthropic };

    replaceExports(moduleExports, 'OpenAI', WrappedOpenAI);

    expect(moduleExports).toEqual({ OpenAI: WrappedOpenAI, default: Anthropic });
  });

  it.each([
    ['missing', {}],
    ['not a function', { OpenAI: { apiKey: 'sk-proj-abc123' } }],
  ])('leaves the exports unchanged when the export is %s', (_, moduleExports: Record<string, unknown>) => {
    const before = { ...moduleExports };

    replaceExports(moduleExports, 'OpenAI', WrappedOpenAI);

    expect(moduleExports).toEqual(before);
  });

  it('replaces read-only named and default exports', () => {
    const moduleExports: Record<string, unknown> = {};
    Object.defineProperty(moduleExports, 'OpenAI', { get: () => OpenAI, enumerable: true, configurable: true });
    Object.defineProperty(moduleExports, 'default', { value: OpenAI, writable: false, configurable: true });

    replaceExports(moduleExports, 'OpenAI', WrappedOpenAI);

    expect(moduleExports.OpenAI).toBe(WrappedOpenAI);
    expect(moduleExports.default).toBe(WrappedOpenAI);
  });
});
