import type {
  BaseNode,
  ExportAllNode,
  ExportDefaultNode,
  ExportNamedNode,
  IdentifierNode,
  ProgramBody,
  VariableDeclarationNode,
} from './ast';
import {
  collectAssignedNames,
  declarationOf,
  declaredNames,
  exportedName,
  isCallToMethod,
  isTypeOnlyExport,
} from './ast';
import { isCommonJsModule, wrapCommonJsExports } from './commonjs';
import {
  bindWrapper,
  collectDeclaringStatements,
  collectManuallyWrappedLocals,
  wrapDefaultExport,
  wrapDefaultReexport,
  wrapDefaultSpecifier,
  type WrapExpression,
  wrapForeignExport,
  wrapInlineExport,
  wrapSpecifierExports,
} from './exports';
import type { RewriteState } from './rewriter';

const DEFAULT = 'default';

export interface WrapExportsOptions {
  /**
   * Names of the wrapper functions. An export of an ES module that already
   * holds a call to one of them stays as written. A CommonJS module has no
   * such check, as its exports are only known when it runs.
   */
  handWrappers?: readonly string[];
}

/** Every name an ES module exports with a value, without `export *`. */
export function collectExportNames(ast: ProgramBody): Set<string> {
  const names = new Set<string>();
  for (const node of ast.body) {
    if (node.type === 'ExportDefaultDeclaration') {
      names.add(DEFAULT);
    } else if (node.type === 'ExportNamedDeclaration' && !isTypeOnlyExport(node as ExportNamedNode)) {
      const { declaration, specifiers } = node as ExportNamedNode;
      for (const name of (declaration && declaredNames(declaration)) || []) names.add(name);
      for (const specifier of specifiers ?? []) {
        const name = isTypeOnlyExport(specifier) ? undefined : exportedName(specifier.exported);
        if (name) names.add(name);
      }
    }
  }
  return names;
}

/**
 * Wraps exports of a module in place, in every export form of an ES module
 * and in a CommonJS module.
 *
 * @param wrappers export name → the expression that wraps it. `default` is
 * the default export.
 * @returns the names of the exports it wrapped. For a CommonJS module,
 * these are all names of `wrappers`, as its exports are only known when
 * it runs. The same holds for the names that `export *` can give.
 */
export function wrapExports(
  { ast, state }: { ast: ProgramBody; state: RewriteState },
  wrappers: ReadonlyMap<string, WrapExpression>,
  { handWrappers = [] }: WrapExportsOptions = {},
): Set<string> {
  if (wrappers.size === 0) return new Set();
  if (isCommonJsModule(ast)) {
    wrapCommonJsExports(state, wrappers);
    return new Set(wrappers.keys());
  }

  const wrapped = new Set<string>();
  const handWrapped = collectManuallyWrappedLocals(ast, handWrappers);
  const declaringStatements = collectDeclaringStatements(ast);

  // Only a `let` or `var` binding is checked, so most modules are not walked.
  let assignedNames: Set<string> | undefined;
  const isAssignedLater = (name: string, declaringStatement: BaseNode): boolean => {
    const declaration = declarationOf(declaringStatement);
    if (declaration?.type !== 'VariableDeclaration' || (declaration as VariableDeclarationNode).kind === 'const') {
      return false;
    }
    return (assignedNames ??= collectAssignedNames(ast.body)).has(name);
  };

  // Named exports go first. The default export may be a binding that a
  // named export already wrapped.
  for (const node of ast.body) {
    if (node.type !== 'ExportNamedDeclaration') continue;
    const exportNode = node as ExportNamedNode;

    if (exportNode.declaration) {
      for (const name of declaredNames(exportNode.declaration) ?? []) {
        const wrap = wrappers.get(name);
        if (!wrap) continue;
        if (handWrapped.has(name)) {
          state.report.alreadyWrapped.push(name);
        } else if (wrapInlineExport(state, exportNode, name, wrap, isAssignedLater(name, exportNode))) {
          wrapped.add(name);
        }
      }
      continue;
    }

    wrapSpecifierExports(state, exportNode, (specifier, sourceLiteral, prelude) => {
      const exported = exportedName(specifier.exported);
      const local = exportedName(specifier.local);
      const wrap = exported ? wrappers.get(exported) : undefined;
      if (!exported || !local || !wrap) return undefined;

      if (sourceLiteral) {
        wrapped.add(exported);
        return exported === DEFAULT
          ? wrapDefaultReexport(state, local, sourceLiteral, prelude, wrap)
          : wrapForeignExport(state, local, exported, sourceLiteral, prelude, wrap);
      }
      if (handWrapped.has(local)) {
        state.report.alreadyWrapped.push(exported);
        return undefined;
      }

      const declaringStatement = declaringStatements.get(local);
      if (exported === DEFAULT) {
        wrapped.add(exported);
        return wrapDefaultSpecifier(state, local, declaringStatement, wrap);
      }
      if (!declaringStatement) return undefined;

      // One binding per exported name, as `export { handler as GET, handler
      // as POST }` gives each name its own wrap expression.
      const wrappedName = `__SENTRY_WRAPPED_${exported}__`;
      bindWrapper(state, wrappedName, local, declaringStatement, wrap, isAssignedLater(local, declaringStatement));
      wrapped.add(exported);
      return `${wrappedName} as ${exported}`;
    });
  }

  const wrapDefault = wrappers.get(DEFAULT);
  for (const node of wrapDefault ? ast.body : []) {
    if (node.type !== 'ExportDefaultDeclaration') continue;
    const { declaration } = node as ExportDefaultNode;
    // `export default interface X {}` and overload signatures have no value.
    if (/^TS(\w+Declaration|DeclareFunction)$/.test(declaration.type)) continue;

    const isHandWrapped =
      handWrappers.some(wrapper => isCallToMethod(declaration, wrapper)) ||
      (declaration.type === 'Identifier' && handWrapped.has((declaration as IdentifierNode).name));
    if (isHandWrapped) {
      state.report.alreadyWrapped.push(DEFAULT);
    } else {
      wrapDefaultExport(state, node as ExportDefaultNode, wrapDefault as WrapExpression);
      wrapped.add(DEFAULT);
    }
  }

  for (const name of wrapStarExports(ast, state, wrappers)) wrapped.add(name);

  return wrapped;
}

/**
 * Exports the wrapped value of every name that the module can only get
 * through `export *`. An export of the module itself goes before one of
 * the same name from `export *`, so each of these names is then exported
 * with the value `undefined` when no `export *` gives it.
 */
function wrapStarExports(
  ast: ProgramBody,
  state: RewriteState,
  wrappers: ReadonlyMap<string, WrapExpression>,
): string[] {
  const starExports = ast.body
    .filter(node => node.type === 'ExportAllDeclaration')
    .map(node => node as ExportAllNode)
    // `export * as ns from` exports one namespace object.
    .filter(node => !node.exported && !isTypeOnlyExport(node) && typeof node.source?.value === 'string');
  if (starExports.length === 0) return [];

  const ownNames = collectExportNames(ast);
  // `export *` does not give the default export.
  const names = [...wrappers.keys()].filter(name => name !== DEFAULT && !ownNames.has(name));
  if (names.length === 0) return [];

  // Each import goes next to its `export *`. Modules run in the order of
  // the statements that load them, so the source still runs in its turn.
  const namespaces = starExports.map((node, index) => {
    const namespace = `__SENTRY_STAR_${index}__`;
    state.insert(node.end, `\nimport * as ${namespace} from ${JSON.stringify(node.source?.value)};`);
    return namespace;
  });

  // The namespaces are read by a computed name, as a bundler warns about
  // a name that it cannot find in the module.
  state.append(`
function __SENTRY_STAR_EXPORT__(name) {
  var namespaces = [${namespaces.join(', ')}];
  for (var i = 0; i < namespaces.length; i++) {
    if (name in namespaces[i]) return namespaces[i][name];
  }
  return undefined;
}
`);
  for (const name of names) {
    const wrap = wrappers.get(name) as WrapExpression;
    const original = `__SENTRY_STAR_${name}__`;
    const wrappedName = `__SENTRY_WRAPPED_${name}__`;
    state.append(
      `const ${original} = __SENTRY_STAR_EXPORT__(${JSON.stringify(name)});\n` +
        `const ${wrappedName} = ${wrap(original)};\n` +
        `export { ${wrappedName} as ${name} };\n`,
    );
  }
  state.needsImport = true;
  return names;
}
