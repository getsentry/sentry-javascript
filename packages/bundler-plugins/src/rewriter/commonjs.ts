import type { MemberExpressionNode, ProgramBody } from './ast';
import { walk } from './ast';
import type { WrapExpression } from './exports';
import type { RewriteState } from './rewriter';

const ESM_STATEMENTS = new Set([
  'ImportDeclaration',
  'ExportNamedDeclaration',
  'ExportDefaultDeclaration',
  'ExportAllDeclaration',
]);

/**
 * Whether the module sets `module.exports` or a property of `exports`, and
 * has no import or export statement. A bundler reads such a module as
 * CommonJS, and an `import` added to it would change that.
 */
export function isCommonJsModule(ast: ProgramBody): boolean {
  if (ast.body.some(node => ESM_STATEMENTS.has(node.type))) return false;

  let usesExports = false;
  walk(ast.body, node => {
    if (usesExports || node.type !== 'MemberExpression') return;
    const { object, property } = node as MemberExpressionNode;
    usesExports =
      object?.type === 'Identifier' &&
      (object.name === 'exports' || (object.name === 'module' && property?.name === 'exports'));
  });
  return usesExports;
}

/**
 * Wraps exports of a CommonJS module at the end of the module, when
 * `module.exports` has its last value. A function as `module.exports` is
 * the default export, as it is for a bundler that imports the module.
 *
 * @param wrappers export name → the expression that wraps it
 */
export function wrapCommonJsExports(state: RewriteState, wrappers: ReadonlyMap<string, WrapExpression>): void {
  const exported = '__SENTRY_EXPORTS__';
  const set = '__SENTRY_SET_EXPORT__';
  const lines: string[] = [];

  for (const [name, wrap] of wrappers) {
    if (name === 'default') continue;
    const key = JSON.stringify(name);
    lines.push(`  if (${key} in ${exported}) ${set}(${key}, ${wrap(`${exported}[${key}]`)});`);
  }

  const wrapDefault = wrappers.get('default');
  if (wrapDefault) {
    lines.push(
      `  if (typeof ${exported} === 'function') module.exports = ${wrapDefault(exported)};`,
      `  else if ('default' in ${exported}) ${set}('default', ${wrapDefault(`${exported}.default`)});`,
    );
  }

  // A compiler can define an export with only a getter. In strict mode, an
  // assignment to it throws, so such an export stays as it is.
  state.append(
    `\n;(function () {\n  var ${exported} = module.exports;\n` +
      `  if (Object(${exported}) !== ${exported}) return;\n` +
      `  function ${set}(name, value) { try { ${exported}[name] = value; } catch (e) {} }\n` +
      `${lines.join('\n')}\n})();\n`,
  );
  state.needsImport = true;
}
