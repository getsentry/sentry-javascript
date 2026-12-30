import { stringifyForCodeInjection } from '@sentry/core';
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
 * `module.exports` has its last value. The module then exports a new
 * object. The object that it exported can belong to another module, and
 * can have exports with only a getter, so it stays as it is.
 *
 * A function as `module.exports` becomes the default export of the new
 * object, as it is for a bundler that imports the module.
 *
 * @param wrappers export name → the expression that wraps it
 */
export function wrapCommonJsExports(state: RewriteState, wrappers: ReadonlyMap<string, WrapExpression>): void {
  const exported = '__SENTRY_EXPORTS__';
  const properties = '__SENTRY_EXPORT_PROPERTIES__';
  const isFunction = '__SENTRY_EXPORTS_FUNCTION__';
  const set = '__SENTRY_SET_EXPORT__';
  const wrapDefault = wrappers.get('default') ?? (target => target);

  const lines = [
    `  if (${isFunction}) { ${properties}.__esModule = { value: true }; ${set}('default', ${wrapDefault(exported)}); }`,
  ];
  if (wrappers.has('default')) {
    lines.push(`  else if ('default' in ${exported}) ${set}('default', ${wrapDefault(`${exported}.default`)});`);
  }
  for (const [name, wrap] of wrappers) {
    if (name === 'default') continue;
    const key = stringifyForCodeInjection(name);
    lines.push(`  if (${key} in ${exported}) ${set}(${key}, ${wrap(`${exported}[${key}]`)});`);
  }

  // Only the enumerable properties of a function are exports.
  state.append(
    `\n;(function () {\n  var ${exported} = module.exports;\n` +
      `  if (Object(${exported}) !== ${exported}) return;\n` +
      `  var ${isFunction} = typeof ${exported} === 'function';\n` +
      `  var ${properties} = Object.getOwnPropertyDescriptors(${isFunction} ? Object.assign({}, ${exported}) : ${exported});\n` +
      `  function ${set}(name, value) {\n` +
      `    ${properties}[name] = { value: value, enumerable: true, writable: true, configurable: true };\n  }\n` +
      `${lines.join('\n')}\n` +
      `  module.exports = Object.create(${isFunction} ? Object.prototype : Object.getPrototypeOf(${exported}), ${properties});\n` +
      `})();\n`,
  );
  state.needsImport = true;
}
