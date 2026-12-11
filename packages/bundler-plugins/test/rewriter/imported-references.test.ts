import { beforeAll, describe, expect, it } from 'vitest';
import { findImportedReferences } from '../../src/rewriter/imported-references';
import { loadParser, parseModule } from '../../src/rewriter/parse';

beforeAll(async () => {
  await loadParser();
});

const wantRouter = (module: string, name: string): boolean => module === 'router' && name === 'create';

/** Each reference as `source text` plus `()` when it is called. */
function references(code: string, id = 'module.tsx'): string[] {
  return findImportedReferences(parseModule(code, id), wantRouter).map(
    reference => `${code.slice(reference.node.start, reference.node.end)}${reference.call ? '()' : ''}`,
  );
}

describe('findImportedReferences', () => {
  it('finds JSX element names of a capitalized import and of a namespace member', () => {
    const want = (module: string, name: string): boolean => module === 'router' && name === 'Routes';
    const code = [
      "import { Routes, Routes as routes } from 'router';",
      "import * as R from 'router';",
      'const a = <Routes><R.Routes /></Routes>;',
      'const b = <routes />;',
      'const c = <div Routes="x" />;',
    ].join('\n');
    const found = findImportedReferences(parseModule(code, 'module.tsx'), want).map(reference =>
      code.slice(reference.node.start, reference.node.end),
    );
    expect(found).toEqual(['Routes', 'R.Routes', 'Routes']);
  });

  it('marks the local name of an export specifier', () => {
    const code = "import { create } from 'router';\nexport { create };";
    const [reference] = findImportedReferences(parseModule(code, 'module.ts'), wantRouter);
    expect(reference?.exported).toBe(true);
  });

  it('finds a call of a named import', () => {
    expect(references("import { create } from 'router';\ncreate([]);")).toEqual(['create()']);
  });

  it('finds a call of an aliased import', () => {
    expect(references("import { create as make } from 'router';\nmake([]);")).toEqual(['make()']);
  });

  it('finds a call of an import with a string name', () => {
    expect(references("import { 'create' as make } from 'router';\nmake([]);")).toEqual(['make()']);
  });

  it('finds a call through a namespace import', () => {
    expect(
      references("import * as R from 'router';\nR.create([]);\nR['create']([]);\nR.other();\nR[dynamic]();"),
    ).toEqual(['R.create()', "R['create']()"]);
  });

  it('finds an optional call', () => {
    expect(references("import { create } from 'router';\ncreate?.([]);")).toEqual(['create()']);
  });

  it('finds calls in nested functions, classes and JSX', () => {
    const code = [
      "import { create } from 'router';",
      'function a() { return () => create(); }',
      'class B { field = create(); method() { return create(); } static { create(); } }',
      'const c = <div onClick={() => create()} />;',
    ].join('\n');
    expect(references(code)).toEqual(['create()', 'create()', 'create()', 'create()', 'create()']);
  });

  it('reports reads that are not calls', () => {
    const code = [
      "import { create } from 'router';",
      'const alias = create;',
      'wrap(create);',
      'new create();',
      'export { create };',
      'export default create;',
      'const object = { create };',
    ].join('\n');
    expect(references(code)).toEqual(['create', 'create', 'create', 'create', 'create', 'create']);
  });

  it('ignores names that are keys, members or labels', () => {
    const code = [
      "import { create } from 'router';",
      'other.create();',
      'const object = { create: 1, create() {} };',
      'class C { create() {} create = 1; }',
      'create: for (;;) { break create; }',
      'const { create: renamed } = other;',
    ].join('\n');
    expect(references(code)).toEqual([]);
  });

  it.each([
    ['a parameter', 'function f(create) { create(); }'],
    ['an arrow parameter', 'const f = create => create();'],
    ['a destructured parameter', 'function f({ a: [create] }) { create(); }'],
    ['a block const', '{ const create = other; create(); }'],
    ['a var in a function', 'function f() { if (x) { var create = other; } create(); }'],
    ['a function declaration in a block', '{ function create() {} create(); }'],
    ['a class declaration in a block', '{ class create {} new create(); }'],
    ['a catch parameter', 'try {} catch (create) { create(); }'],
    ['a for-of binding', 'for (const create of list) { create(); }'],
    ['a for binding', 'for (let create = other; ; ) { create(); }'],
    ['a switch case binding', 'switch (x) { case 1: const create = other; create(); }'],
    ['the name of a function expression', 'const f = function create() { create(); };'],
    ['the name of a class expression', 'const C = class create { m() { create(); } };'],
  ])('ignores a call that %s shadows', (_name, body) => {
    expect(references(`import { create } from 'router';\n${body}`)).toEqual([]);
  });

  it('ignores a namespace that a local declaration shadows', () => {
    expect(references("import * as R from 'router';\nfunction f(R) { R.create(); }")).toEqual([]);
  });

  it('finds reads in default values and computed keys of patterns', () => {
    expect(
      references("import { create } from 'router';\nfunction f(a = create()) {}\nconst { [create()]: b } = other;"),
    ).toEqual(['create()', 'create()']);
  });

  it('finds a call in a block that does not shadow the name', () => {
    expect(references("import { create } from 'router';\n{ const other = 1; create(); }")).toEqual(['create()']);
  });

  it('ignores other modules, other exports and type-only imports', () => {
    const code = [
      "import { create as fromElsewhere } from 'elsewhere';",
      "import { other } from 'router';",
      "import type { create as typeOnly } from 'router';",
      "import { type create as inlineType } from 'router';",
      'fromElsewhere(); other(); typeOnly(); inlineType();',
    ].join('\n');
    expect(references(code, 'module.ts')).toEqual([]);
  });

  it('ignores type positions and finds reads inside type assertions', () => {
    const code = [
      "import { create } from 'router';",
      'type T = typeof create;',
      'let value: ReturnType<typeof create>;',
      '(create as any)();',
      'create!();',
    ].join('\n');
    expect(references(code, 'module.ts')).toEqual(['create', 'create']);
  });

  it('ignores re-exports with a source', () => {
    expect(references("export { create } from 'router';\nexport * from 'router';")).toEqual([]);
  });

  it('finds a default import by the name `default`', () => {
    const ast = parseModule("import create from 'router';\ncreate();", 'module.ts');
    const found = findImportedReferences(ast, (module, name) => module === 'router' && name === 'default');
    expect(found.map(reference => [reference.module, reference.name, !!reference.call])).toEqual([
      ['router', 'default', true],
    ]);
  });

  it('gives the module and export name of each reference', () => {
    const ast = parseModule(
      "import { create as make } from 'router';\nimport * as R from 'router';\nmake(); R.create;",
      'module.ts',
    );
    expect(findImportedReferences(ast, wantRouter).map(({ module, name }) => ({ module, name }))).toEqual([
      { module: 'router', name: 'create' },
      { module: 'router', name: 'create' },
    ]);
  });
});
