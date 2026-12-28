import { defineIntegration } from '@sentry/core';
import { describe, expect, it, vi } from 'vitest';
import defineIntegrationLoader from '../../src/config/loaders/defineIntegrationLoader';

/**
 * Runs the loader output as a module, with the real `defineIntegration`.
 */
function evaluate(output: string): Record<string, unknown> {
  const body = output
    .replace(/^import \{ defineIntegration(?: as ([\w$]+))? \} from "@sentry\/core";$/m, (_, alias) =>
      alias ? `const ${alias} = defineIntegration;` : '',
    )
    .replace(/^export const (\w+)/gm, 'exports.$1');
  const exports: Record<string, unknown> = {};
  // oxlint-disable-next-line no-implied-eval
  new Function('exports', 'defineIntegration', body)(exports, defineIntegration);

  return exports;
}

describe('defineIntegrationLoader', () => {
  it('moves `defineIntegration(fn)` into an arrow that still records the options', () => {
    const output = defineIntegrationLoader(
      [
        'import { defineIntegration } from "@sentry/core";',
        'const _fooIntegration = (options = {}) => ({ name: "Foo" });',
        'export const fooIntegration = defineIntegration(_fooIntegration, { libraryOptions: ["router"] });',
      ].join('\n'),
    );

    expect(output).toContain(
      'export const fooIntegration = ((...__sentryArgs) => defineIntegration(_fooIntegration, { libraryOptions: ["router"] })(...__sentryArgs));',
    );
    const { fooIntegration } = evaluate(output) as { fooIntegration: (options: object) => object };
    expect(fooIntegration({ debug: true })).toEqual({
      name: 'Foo',
      _options: { debug: true },
      _libraryOptions: ['router'],
    });
  });

  it('rewrites `defineIntegration` imported under another name', () => {
    const output = defineIntegrationLoader(
      [
        'import { defineIntegration as defineIntegration$1 } from "@sentry/core";',
        'export const dedupeIntegration = defineIntegration$1(() => ({ name: "Dedupe" }));',
      ].join('\n'),
    );

    const { dedupeIntegration } = evaluate(output) as { dedupeIntegration: () => object };
    expect(output).not.toContain('= defineIntegration$1(');
    expect(dedupeIntegration()).toEqual({ name: 'Dedupe', _options: undefined, _libraryOptions: undefined });
  });

  it('leaves calls with a computed integration function unchanged, so it is still computed once', () => {
    const source = [
      'import { defineIntegration } from "@sentry/core";',
      'export const groqIntegration = defineIntegration(createOpenAiCompatibleIntegration({ name: "Groq" }));',
    ].join('\n');

    expect(defineIntegrationLoader(source)).toBe(source);
  });

  it('keeps the lines of the original code in place', () => {
    const source = [
      'import { defineIntegration } from "@sentry/core";',
      'const _fooIntegration = () => ({ name: "Foo" });',
      'export const fooIntegration = defineIntegration(_fooIntegration);',
      'export const marker = "line 4";',
    ].join('\n');

    expect(defineIntegrationLoader(source).split('\n')[3]).toBe('export const marker = "line 4";');
  });

  it('leaves files without an imported `defineIntegration` unchanged', () => {
    const source =
      'function defineIntegration(fn) { return fn; }\nexport const foo = defineIntegration(() => ({ name: "Foo" }));';

    expect(defineIntegrationLoader(source)).toBe(source);
  });

  it('leaves files it cannot parse unchanged', () => {
    const source = 'import { defineIntegration } from "@sentry/core"; const = ;';

    expect(defineIntegrationLoader(source)).toBe(source);
  });
});

/**
 * Runs the loader output as a module with `__SENTRY_TRACING__` set as a build would set it, and the given bindings in
 * place of its imports.
 */
function evaluateWithTracingFlag(
  output: string,
  tracingFlag: boolean | undefined,
  bindings: Record<string, unknown>,
): Record<string, unknown> {
  const body = output.replace(/^import .*;$/gm, '').replace(/^export const (\w+)/gm, 'exports.$1');
  const exports: Record<string, unknown> = {};
  // oxlint-disable-next-line no-implied-eval
  new Function('exports', '__SENTRY_TRACING__', ...Object.keys(bindings), body)(
    exports,
    tracingFlag,
    ...Object.values(bindings),
  );

  return exports;
}

describe('defineIntegrationLoader hasSpansEnabled guard', () => {
  it.each([
    { tracingFlag: false, expected: false },
    { tracingFlag: true, expected: true },
    { tracingFlag: undefined, expected: true },
  ])(
    'returns what hasSpansEnabled returns and still reads its options when __SENTRY_TRACING__ is $tracingFlag',
    ({ tracingFlag, expected }) => {
      const output = defineIntegrationLoader(
        [
          'import { getClient, hasSpansEnabled } from "@sentry/core";',
          'export const isRecording = () => hasSpansEnabled(getClient().getOptions());',
        ].join('\n'),
      );
      const getOptions = vi.fn(() => ({ tracesSampleRate: 1 }));
      const hasSpansEnabled = (options: { tracesSampleRate?: number }) =>
        tracingFlag !== false && options.tracesSampleRate != null;

      const { isRecording } = evaluateWithTracingFlag(output, tracingFlag, {
        getClient: () => ({ getOptions }),
        hasSpansEnabled,
      }) as { isRecording: () => boolean };

      expect(isRecording()).toBe(expected);
      expect(getOptions).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['an import from @sentry/core', 'import { hasSpansEnabled } from "@sentry/core";', 'hasSpansEnabled'],
    ['a renamed import', 'import { hasSpansEnabled as hasSpansEnabled$1 } from "@sentry/core";', 'hasSpansEnabled$1'],
    [
      'an import from another SDK chunk',
      'import { pn as hasSpansEnabled } from "./cacheOrigin.js";',
      'hasSpansEnabled',
    ],
  ])('skips the call when tracing is excluded, for %s', (_, importStatement, localName) => {
    const output = defineIntegrationLoader(
      [importStatement, `export const shouldDropSpan = () => !${localName}();`].join('\n'),
    );
    const hasSpansEnabled = vi.fn(() => true);

    const { shouldDropSpan } = evaluateWithTracingFlag(output, false, { [localName]: hasSpansEnabled }) as {
      shouldDropSpan: () => boolean;
    };

    expect(shouldDropSpan()).toBe(true);
    expect(hasSpansEnabled).not.toHaveBeenCalled();
  });

  it('skips the call when tracing is excluded, for a function declared in the same chunk', () => {
    const output = defineIntegrationLoader(
      [
        'const calls = [];',
        'function hasSpansEnabled() { calls.push("hasSpansEnabled"); return true; }',
        'export const shouldDropSpan = () => !hasSpansEnabled();',
        'export const getCalls = () => calls;',
      ].join('\n'),
    );

    const { shouldDropSpan, getCalls } = evaluateWithTracingFlag(output, false, {}) as {
      shouldDropSpan: () => boolean;
      getCalls: () => string[];
    };

    expect(shouldDropSpan()).toBe(true);
    expect(getCalls()).toEqual([]);
  });

  it('guards a call inside an inline integration function that it also moves into an arrow', () => {
    const output = defineIntegrationLoader(
      [
        'import { defineIntegration, hasSpansEnabled } from "@sentry/core";',
        'export const fooIntegration = defineIntegration(() => ({ name: "Foo", recordsSpans: hasSpansEnabled() }));',
      ].join('\n'),
    );
    const hasSpansEnabled = vi.fn(() => true);

    const { fooIntegration } = evaluateWithTracingFlag(output, false, { defineIntegration, hasSpansEnabled }) as {
      fooIntegration: () => object;
    };

    expect(fooIntegration()).toEqual({
      name: 'Foo',
      recordsSpans: false,
      _options: undefined,
      _libraryOptions: undefined,
    });
    expect(hasSpansEnabled).not.toHaveBeenCalled();
  });
});
