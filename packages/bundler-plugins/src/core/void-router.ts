import type { BaseNode, IdentifierNode, PropertyNode, VariableDeclarationNode } from '../rewriter/ast';
import { exportedName } from '../rewriter/ast';
import { addImport } from '../rewriter/imports';
import type { RewriteRule } from '../rewriter/rewriter';

const MATCH_PAGE = '__sentryMatchPage';
const TO_URL = '__sentryToUrlString';

function declaresRouter(node: BaseNode): boolean {
  if (node.type !== 'VariableDeclaration') return false;
  return ((node as VariableDeclarationNode).declarations ?? []).some(({ id }) => {
    const pattern = id as (IdentifierNode & { properties?: PropertyNode[] }) | undefined;
    return pattern?.type === 'ObjectPattern' && pattern.properties?.some(({ key }) => exportedName(key) === 'router');
  });
}

/**
 * Gives the client router of a Void app to `voidRouterBrowserTracingIntegration`. Void creates the router in a module
 * that it generates, and the app cannot get it before the first page renders. The rule uses a global and not an import
 * from an SDK, because the browser SDK of the app is not known.
 */
export function createVoidRouterRule(): RewriteRule {
  return {
    name: 'void-router',
    // The ID starts with a null byte, because the module is virtual.
    include: { id: /virtual:void-pages-client$/ },
    apply({ ast, state }) {
      const start = ast.body.find(declaresRouter);
      if (!start) return;

      addImport(
        state,
        ast,
        `import { matchPage as ${MATCH_PAGE}, toUrlString as ${TO_URL} } from "void/pages-client";`,
      );
      // The app calls `Sentry.init()` in its layout, which loads while the router starts.
      state.insert(
        start.start,
        `Object.assign(globalThis.__SENTRY_VOID__ ??= {}, { matchPage: ${MATCH_PAGE}, toUrlString: ${TO_URL} });\n`,
      );
      state.append('\nglobalThis.__SENTRY_VOID__.router = router;\nglobalThis.__SENTRY_VOID__.onRouter?.(router);\n');
    },
  };
}
