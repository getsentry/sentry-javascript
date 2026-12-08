import { beforeAll, describe, expect, it } from 'vitest';
import { applyEdits } from '../../src/rewriter/edits';
import type { WrapExpression } from '../../src/rewriter/exports';
import { loadParser, parseModule } from '../../src/rewriter/parse';
import { createRewriteState, type RewriteState } from '../../src/rewriter/rewriter';
import { collectExportNames, wrapExports } from '../../src/rewriter/wrap-exports';

beforeAll(async () => {
  await loadParser();
});

const wrapAs =
  (name: string): WrapExpression =>
  target =>
    `wrap${name}(${target})`;

const wrappers = new Map([
  ['default', wrapAs('Default')],
  ['GET', wrapAs('Get')],
  ['POST', wrapAs('Post')],
]);

/** Wraps the exports of `code`. The result must still parse. */
function rewrite(code: string, id = 'module.ts'): { output: string; wrapped: string[]; state: RewriteState } {
  const ast = parseModule(code, id);
  const state = createRewriteState(code);
  const wrapped = wrapExports({ ast, state }, wrappers, { handWrappers: ['wrapGet', 'wrapDefault'] });
  const output = applyEdits(code, state.edits).toString();
  expect(() => parseModule(output, id)).not.toThrow();
  return { output, wrapped: [...wrapped], state };
}

describe('collectExportNames', () => {
  it('finds the names of every export form but `export *`', () => {
    const ast = parseModule(
      [
        'export const a = 1, { b, c: [d] } = value;',
        'export function e() {}',
        'export class F {}',
        'export { g as h, i as "j" };',
        "export { k } from './k';",
        "export * from './star';",
        "export * as namespace from './namespace';",
        'export type { T };',
        'export { type U, v };',
        'export interface W {}',
        'export default 1;',
      ].join('\n'),
      'module.ts',
    );

    expect([...collectExportNames(ast)].sort()).toEqual(['F', 'a', 'b', 'd', 'default', 'e', 'h', 'j', 'k', 'v']);
  });
});

describe('wrapExports', () => {
  it('wraps an inline function and leaves exports that are not listed', () => {
    const { output, wrapped } = rewrite('export async function GET() {}\nexport const dynamic = "force-static";');

    expect(output).toBe(
      'export { __SENTRY_WRAPPED_GET__ as GET };\nasync function GET() {}\n' +
        'const __SENTRY_WRAPPED_GET__ = wrapGet(GET);\n\nexport const dynamic = "force-static";',
    );
    expect(wrapped).toEqual(['GET']);
  });

  it('wraps every listed name of one declaration with its own expression', () => {
    const { output, wrapped } = rewrite('export const GET = handler, POST = handler, other = 1;');

    expect(output).toContain('export { __SENTRY_WRAPPED_GET__ as GET, __SENTRY_WRAPPED_POST__ as POST, other };');
    expect(output).toContain('const __SENTRY_WRAPPED_GET__ = wrapGet(GET);');
    expect(output).toContain('const __SENTRY_WRAPPED_POST__ = wrapPost(POST);');
    expect(wrapped).toEqual(['GET', 'POST']);
  });

  it('gives each exported name of one binding its own wrapper', () => {
    const { output, wrapped } = rewrite(
      'const handler = () => {};\nexport { handler as GET, handler as POST, handler };',
    );

    expect(output).toBe(
      'const handler = () => {};\n' +
        'const __SENTRY_WRAPPED_GET__ = wrapGet(handler);\n\n' +
        'const __SENTRY_WRAPPED_POST__ = wrapPost(handler);\n\n' +
        'export { __SENTRY_WRAPPED_GET__ as GET, __SENTRY_WRAPPED_POST__ as POST };\nexport { handler };',
    );
    expect(wrapped).toEqual(['GET', 'POST']);
  });

  it.each([
    ['export let GET;\nGET = handler;', 'GET'],
    ['export var GET;\nif (condition) GET = a;\nelse GET = b;', 'GET'],
    ['let handler;\nhandler = fn;\nexport { handler as GET };', 'handler'],
    ['let handler;\n({ handler } = handlers);\nexport { handler as GET };', 'handler'],
  ])('wraps the last value of `%s`, which is assigned after its declaration', (code, local) => {
    const { output, wrapped } = rewrite(code);

    expect(output).toContain(`let __SENTRY_WRAPPED_GET__ = wrapGet(${local});`);
    expect(output.endsWith(`\n__SENTRY_WRAPPED_GET__ = wrapGet(${local});`)).toBe(true);
    expect(output).toContain('export { __SENTRY_WRAPPED_GET__ as GET };');
    expect(wrapped).toEqual(['GET']);
  });

  it.each(['export let GET = handler;', 'let handler = fn;\nother = 1;\nexport { handler as GET };'])(
    'binds the wrapper of `%s` once, as nothing assigns the binding later',
    code => {
      const { output } = rewrite(code);

      expect(output).toContain('const __SENTRY_WRAPPED_GET__ = wrapGet(');
      expect(output.match(/__SENTRY_WRAPPED_GET__ = /g)).toHaveLength(1);
    },
  );

  it('wraps a binding that the module imports', () => {
    const { output } = rewrite("import { GET } from './handlers';\nexport { GET };");

    expect(output).toContain("import { GET } from './handlers';\nconst __SENTRY_WRAPPED_GET__ = wrapGet(GET);");
    expect(output).toContain('export { __SENTRY_WRAPPED_GET__ as GET };');
  });

  it('wraps exports that come from another module', () => {
    const { output, wrapped } = rewrite("export { get as GET, default, other } from './handlers';");

    expect(output).toBe(
      "import { get as __SENTRY_REEXPORT_GET__ } from './handlers';\n" +
        'const __SENTRY_WRAPPED_GET__ = wrapGet(__SENTRY_REEXPORT_GET__);\n' +
        "import __SENTRY_REEXPORT_default__ from './handlers';\n" +
        'var __SENTRY_DEFAULT_EXPORT__ = wrapDefault(__SENTRY_REEXPORT_default__);\n' +
        'export { __SENTRY_WRAPPED_GET__ as GET, __SENTRY_DEFAULT_EXPORT__ as default };\n' +
        "export { other } from './handlers';",
    );
    expect(wrapped).toEqual(['GET', 'default']);
  });

  it.each([
    ['export default function Page() {}', 'wrapDefault(Page)'],
    ['export default async () => {};', 'wrapDefault(__SENTRY_DEFAULT_EXPORT__)'],
    ['const Page = () => {};\nexport default Page;', 'wrapDefault(__SENTRY_DEFAULT_EXPORT__)'],
    ['const Page = () => {};\nexport { Page as default };', 'wrapDefault(Page)'],
  ])('wraps the default export of `%s`', (code, expression) => {
    const { output, wrapped } = rewrite(code);

    expect(output).toContain(`__SENTRY_DEFAULT_EXPORT__ = ${expression};`);
    expect(output).toContain('__SENTRY_DEFAULT_EXPORT__ as default');
    expect(wrapped).toEqual(['default']);
  });

  it.each([
    'export const GET = wrapGet(() => {});',
    'const handler = Sentry.wrapGet(() => {});\nexport { handler as GET };',
    'export default wrapDefault(() => {});',
    'const handler = wrapDefault(() => {});\nexport default handler;',
    'const handler = wrapDefault(() => {});\nexport { handler as default };',
  ])('leaves `%s`, which is wrapped by hand', code => {
    const { output, wrapped, state } = rewrite(code);

    expect(output).toBe(code);
    expect(wrapped).toEqual([]);
    expect(state.report.alreadyWrapped).toHaveLength(1);
  });

  it.each([
    'export default interface Props {}',
    'export type { GET };',
    'export { type GET };',
    "export * as GET from './handlers';",
    "export type * from './handlers';",
    'export const other = 1;',
  ])('leaves `%s`', code => {
    const { output, wrapped, state } = rewrite(code);

    expect(output).toBe(code);
    expect(wrapped).toEqual([]);
    expect(state.needsImport).toBe(false);
  });

  it('wraps the names that only `export *` can give', () => {
    const { output, wrapped } = rewrite(
      "export * from './a';\nexport * from './b';\nexport function GET() {}\nexport const other = 1;",
    );

    expect(output).toContain(
      'export * from \'./a\';\nimport * as __SENTRY_STAR_0__ from "./a";\n' +
        'export * from \'./b\';\nimport * as __SENTRY_STAR_1__ from "./b";',
    );
    expect(output).toContain('var namespaces = [__SENTRY_STAR_0__, __SENTRY_STAR_1__];');
    expect(output).toContain(
      'const __SENTRY_STAR_POST__ = __SENTRY_STAR_EXPORT__("POST");\n' +
        'const __SENTRY_WRAPPED_POST__ = wrapPost(__SENTRY_STAR_POST__);\n' +
        'export { __SENTRY_WRAPPED_POST__ as POST };',
    );
    expect(output).not.toContain('__SENTRY_STAR_GET__');
    expect(output).not.toContain('__SENTRY_STAR_default__');
    expect(wrapped).toEqual(['GET', 'POST']);
  });

  it('keeps the source of `export *` after the imports that come before it', () => {
    const { output } = rewrite("import './setup';\nexport * from './handlers';");

    expect(output.indexOf("import './setup';")).toBeLessThan(output.indexOf('from "./handlers";'));
    expect(output.indexOf("import './setup';")).toBeLessThan(output.indexOf("from './handlers';"));
  });

  it('adds nothing for `export *` when the module exports every name itself', () => {
    const { output } = rewrite("export * from './a';\nexport const GET = handler, POST = handler;");

    expect(output).not.toContain('__SENTRY_STAR_');
  });

  it('wraps the exports of a CommonJS module when the module ends', () => {
    const { output, wrapped } = rewrite('module.exports = function handler() {};', 'module.js');

    expect(output).toContain("if (typeof __SENTRY_EXPORTS__ === 'function') module.exports = wrapDefault(");
    expect(output).toContain('if ("GET" in __SENTRY_EXPORTS__) __SENTRY_SET_EXPORT__("GET", wrapGet(');
    expect(wrapped).toEqual(['default', 'GET', 'POST']);
  });

  it('does nothing without wrappers', () => {
    const code = 'export default 1;';
    const state = createRewriteState(code);

    expect(wrapExports({ ast: parseModule(code, 'module.ts'), state }, new Map()).size).toBe(0);
    expect(state.edits).toEqual([]);
  });
});
