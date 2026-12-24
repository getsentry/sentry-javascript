import {
  addImport,
  collectDeclaringStatements,
  type ExportDefaultNode,
  exportedName,
  findNamedExports,
  type IdentifierNode,
  type ProgramBody,
  type RewriteRule,
  walk,
  wrapDefaultExport,
  wrapDefaultReexport,
  wrapDefaultSpecifier,
  wrapSpecifierExports,
} from '@sentry/bundler-plugins/rewriter';
import { ORIGINAL_SERVER_ENTRY_ID, SDK_PACKAGE } from './tunnelRoute';

const WRAPPER = 'wrapFetchWithSentry';

/** Start calls its browser environment `client`. Its server environments have several names. */
export function isServerEnvironment(name: string | undefined): boolean {
  return name !== 'client';
}

/** Whether the module names one of `names`, in any import form (`x`, `x as y`, `ns.x`). */
export function mentionsIdentifier(ast: ProgramBody, names: readonly string[]): boolean {
  let found = false;
  walk(ast.body, node => {
    found ||= node.type === 'Identifier' && names.includes((node as IdentifierNode).name);
  });
  return found;
}

/**
 * Wraps the default export of the app's server entry with `wrapFetchWithSentry`, unless the module
 * already uses it. `makeServerEntryTunnelPlugin` marks the server entry with a query and wraps the
 * default entry of TanStack Start itself.
 */
export function serverEntryRule(debug: boolean): RewriteRule {
  return {
    name: 'server-entry',
    include: {
      id: ORIGINAL_SERVER_ENTRY_ID,
      exclude: /[\\/]node_modules[\\/]/,
      environment: isServerEnvironment,
    },
    apply: ({ ast, id, state }) => {
      if (mentionsIdentifier(ast, [WRAPPER])) {
        state.report.alreadyWrapped.push('default');
        return;
      }

      const wrap = (target: string): string => `${WRAPPER}(${target})`;
      const declaringStatements = collectDeclaringStatements(ast);
      let wrapped = false;

      for (const node of ast.body) {
        if (node.type === 'ExportDefaultDeclaration') {
          wrapDefaultExport(state, node as ExportDefaultNode, wrap);
          wrapped = true;
        }
      }

      for (const node of findNamedExports(ast, 'default')) {
        wrapSpecifierExports(state, node, (specifier, sourceLiteral, prelude) => {
          const local = exportedName(specifier.local);
          if (exportedName(specifier.exported) !== 'default' || !local) return undefined;

          wrapped = true;
          return sourceLiteral
            ? wrapDefaultReexport(state, local, sourceLiteral, prelude, wrap)
            : wrapDefaultSpecifier(state, local, declaringStatements.get(local), wrap);
        });
      }

      if (!wrapped) return;

      state.report.wrapped.push('default');
      addImport(state, ast, `import { ${WRAPPER} } from '${SDK_PACKAGE}';`);
      if (debug) {
        console.log(`[Sentry] Auto-wrapping the server entry ${id}`);
      }
    },
  };
}
