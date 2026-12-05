import { beforeAll, describe, expect, it } from 'vitest';
import { isCommonJsModule, wrapCommonJsExports } from '../../src/rewriter/commonjs';
import { applyEdits } from '../../src/rewriter/edits';
import type { WrapExpression } from '../../src/rewriter/exports';
import { loadParser, parseModule } from '../../src/rewriter/parse';
import { createRewriteState } from '../../src/rewriter/rewriter';

beforeAll(async () => {
  await loadParser();
});

describe('isCommonJsModule', () => {
  it.each([
    ['module.exports = handler;', true],
    ['module.exports.handler = handler;', true],
    ['exports.handler = handler;', true],
    ['function set() { exports.late = 1; }', true],
    ['const handler = () => {};', false],
    ['export default handler;', false],
    ["import x from 'x';\nmodule.exports = x;", false],
    ['export const a = 1;\nmodule.exports.b = 2;', false],
    ["export * from 'x';", false],
  ])('%s → %s', (code, expected) => {
    expect(isCommonJsModule(parseModule(code, 'module.js'))).toBe(expected);
  });
});

describe('wrapCommonJsExports', () => {
  const wrapAs =
    (name: string): WrapExpression =>
    target =>
      `tag(${JSON.stringify(name)}, ${target})`;
  const wrappers = new Map([
    ['default', wrapAs('default')],
    ['GET', wrapAs('GET')],
  ]);

  function tag(name: string, target: unknown): unknown {
    if (typeof target !== 'function') return target;
    return Object.assign((...args: unknown[]) => target(...args), { wrappedAs: name, target });
  }

  /** Runs the module as CommonJS and returns its `module.exports`. */
  function run(code: string): any {
    const state = createRewriteState(code);
    wrapCommonJsExports(state, wrappers);
    const output = applyEdits(code, state.edits).toString();
    const module = { exports: {} };
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function('module', 'exports', 'tag', output)(module, module.exports, tag);
    return module.exports;
  }

  it('wraps a function as the default export, after the module set it', () => {
    const exported = run('"use strict";\nmodule.exports = function first() {};\nmodule.exports = () => "last"');

    expect(exported.wrappedAs).toBe('default');
    expect(exported()).toBe('last');
  });

  it('wraps properties of a function that the module exports', () => {
    const exported = run('function handler() {}\nhandler.GET = () => "get";\nmodule.exports = handler;');

    expect(exported.wrappedAs).toBe('default');
    expect(exported.target.GET.wrappedAs).toBe('GET');
  });

  it('wraps the listed properties of `exports` and leaves the others', () => {
    const exported = run('exports.GET = () => "get";\nexports.default = () => "default";\nexports.other = () => 1;');

    expect(exported.GET.wrappedAs).toBe('GET');
    expect(exported.GET()).toBe('get');
    expect(exported.default.wrappedAs).toBe('default');
    expect(exported.other.wrappedAs).toBeUndefined();
  });

  it('leaves an export that has only a getter', () => {
    const exported = run(
      '"use strict";\nObject.defineProperty(exports, "GET", { enumerable: true, get: function () { return 1; } });',
    );

    expect(exported.GET).toBe(1);
  });

  it('adds no export that the module does not have', () => {
    expect(Object.keys(run('exports.other = 1;'))).toEqual(['other']);
  });

  it.each(['null', '"text"', '1', 'undefined'])('leaves `module.exports = %s`', value => {
    // oxlint-disable-next-line typescript/no-implied-eval
    expect(run(`module.exports = ${value};`)).toBe(new Function(`return ${value};`)());
  });

  it('sets that the module needs the wrapper', () => {
    const state = createRewriteState('module.exports = () => {};');
    wrapCommonJsExports(state, wrappers);

    expect(state.needsImport).toBe(true);
  });
});
