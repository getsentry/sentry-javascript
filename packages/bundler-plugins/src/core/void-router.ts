import type { BaseNode, IdentifierNode, PropertyNode, VariableDeclarationNode } from '../rewriter/ast';
import { exportedName } from '../rewriter/ast';
import { addImport } from '../rewriter/imports';
import type { RewriteRule } from '../rewriter/rewriter';

const MATCH_PAGE = '__sentryMatchPage';

function declaresRouter(node: BaseNode): boolean {
  if (node.type !== 'VariableDeclaration') return false;
  return ((node as VariableDeclarationNode).declarations ?? []).some(({ id }) => {
    const pattern = id as (IdentifierNode & { properties?: PropertyNode[] }) | undefined;
    return pattern?.type === 'ObjectPattern' && pattern.properties?.some(({ key }) => exportedName(key) === 'router');
  });
}

/**
 * Lets `voidRouterBrowserTracingIntegration` find the page of a URL in a Void app. The rule uses a global and not an
 * import from an SDK, because the browser SDK of the app is not known.
 */
export function createVoidRouterRule(): RewriteRule {
  return {
    name: 'void-router',
    // The ID starts with a null byte, because the module is virtual.
    include: { id: /virtual:void-pages-client$/ },
    apply({ ast, state }) {
      const start = ast.body.find(declaresRouter);
      if (!start) return;

      addImport(state, ast, `import { matchPage as ${MATCH_PAGE} } from "void/pages-client";`);
      // Before the router starts, because the layout of the app, which can call `Sentry.init()`, loads during the start.
      state.insert(
        start.start,
        `(globalThis.__SENTRY_VOID__ ??= {}).matchPage = ${MATCH_PAGE};\nglobalThis.__SENTRY_VOID__.onPages?.();\n`,
      );
    },
  };
}
