import { defineIntegration } from '@sentry/core';
import { describe, expect, it } from 'vitest';
import defineIntegrationLoader from '../../src/config/loaders/defineIntegrationLoader';

function runLoader(source: string): Promise<string> {
  return new Promise(resolve => {
    const callback = (_error: Error | null, code?: string): void => resolve(String(code));
    defineIntegrationLoader.call(
      { resourcePath: '/node_modules/@sentry/core/build/esm/index.js', async: () => callback, callback },
      source,
    );
  });
}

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
  it('moves `defineIntegration(fn)` into an arrow that still records the options', async () => {
    const output = await runLoader(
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

  it('rewrites `defineIntegration` imported under another name', async () => {
    const output = await runLoader(
      [
        'import { defineIntegration as defineIntegration$1 } from "@sentry/core";',
        'export const dedupeIntegration = defineIntegration$1(() => ({ name: "Dedupe" }));',
      ].join('\n'),
    );

    const { dedupeIntegration } = evaluate(output) as { dedupeIntegration: () => object };
    expect(output).not.toContain('= defineIntegration$1(');
    expect(dedupeIntegration()).toEqual({ name: 'Dedupe', _options: undefined, _libraryOptions: undefined });
  });

  it('leaves calls with a computed integration function unchanged, so it is still computed once', async () => {
    const source = [
      'import { defineIntegration } from "@sentry/core";',
      'export const groqIntegration = defineIntegration(createOpenAiCompatibleIntegration({ name: "Groq" }));',
    ].join('\n');

    expect(await runLoader(source)).toBe(source);
  });

  it('keeps the lines of the original code in place', async () => {
    const source = [
      'import { defineIntegration } from "@sentry/core";',
      'const _fooIntegration = () => ({ name: "Foo" });',
      'export const fooIntegration = defineIntegration(_fooIntegration);',
      'export const marker = "line 4";',
    ].join('\n');

    expect((await runLoader(source)).split('\n')[3]).toBe('export const marker = "line 4";');
  });

  it('leaves files without an imported `defineIntegration` unchanged', async () => {
    const source =
      'function defineIntegration(fn) { return fn; }\nexport const foo = defineIntegration(() => ({ name: "Foo" }));';

    expect(await runLoader(source)).toBe(source);
  });

  it('leaves files it cannot parse unchanged', async () => {
    const source = 'import { defineIntegration } from "@sentry/core"; const = ;';

    expect(await runLoader(source)).toBe(source);
  });
});
