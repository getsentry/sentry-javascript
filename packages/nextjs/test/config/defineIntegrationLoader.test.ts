import { describe, expect, it } from 'vitest';
import defineIntegrationLoader from '../../src/config/loaders/defineIntegrationLoader';

/**
 * Runs the loader output as a module, with `@sentry/core` stubbed to a recording helper.
 */
function evaluate(output: string): Record<string, unknown> {
  const body = output
    .replace(
      /^import \{ _INTERNAL_createIntegration as (\w+) \} from "@sentry\/core";$/m,
      'const $1 = createIntegration;',
    )
    .replace(/^import \{ defineIntegration \} from "@sentry\/core";$/m, '')
    .replace(/^export const (\w+)/gm, 'exports.$1');
  const exports: Record<string, unknown> = {};
  const createIntegration = (fn: (...args: unknown[]) => object, args: unknown[], config?: unknown) => ({
    ...fn(...args),
    _options: args[0],
    _config: config,
  });
  // oxlint-disable-next-line no-implied-eval
  new Function('exports', 'createIntegration', body)(exports, createIntegration);

  return exports;
}

describe('defineIntegrationLoader', () => {
  it('rewrites `defineIntegration(fn)` into an arrow that records the options', () => {
    const output = defineIntegrationLoader(
      [
        'import { defineIntegration } from "@sentry/core";',
        'const _fooIntegration = (options = {}) => ({ name: "Foo" });',
        'export const fooIntegration = defineIntegration(_fooIntegration, { libraryOptions: ["router"] });',
      ].join('\n'),
    );

    expect(output).not.toMatch(/defineIntegration\(/);
    const { fooIntegration } = evaluate(output) as { fooIntegration: (options: object) => object };
    expect(fooIntegration({ debug: true })).toEqual({
      name: 'Foo',
      _options: { debug: true },
      _config: { libraryOptions: ['router'] },
    });
  });

  it('imports the helper from the module `defineIntegration` came from', () => {
    const output = defineIntegrationLoader(
      [
        'import { defineIntegration as defineIntegration$1 } from "../integration.js";',
        'const dedupeIntegration = defineIntegration$1(() => ({ name: "Dedupe" }));',
      ].join('\n'),
    );

    expect(output).toContain(
      'import { _INTERNAL_createIntegration as __sentryCreateIntegration0 } from "../integration.js";',
    );
    expect(output).toContain(
      'const dedupeIntegration = ((...__sentryArgs) => __sentryCreateIntegration0(() => ({ name: "Dedupe" }), __sentryArgs));',
    );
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
