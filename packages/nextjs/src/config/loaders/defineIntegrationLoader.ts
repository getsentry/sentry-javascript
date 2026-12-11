import {
  type CallExpressionNode,
  createCallSiteRewriter,
  createTransformLoader,
  exportedName,
  type ImportDeclarationNode,
  type RewriteRule,
  walk,
} from '@sentry/bundler-plugins/rewriter';

// NOTE: This file must not import anything from outside `src/config/loaders`. See `wrappingLoader.ts`.

// Moving the call into the arrow evaluates its argument on every call instead of once, which only stays the same
// for a plain reference or an inline function.
const REWRITABLE_ARGUMENTS = new Set(['Identifier', 'ArrowFunctionExpression', 'FunctionExpression']);

/**
 * Moves the `defineIntegration(fn)` calls in the SDK's build output into an arrow,
 * `(...args) => defineIntegration(fn)(...args)`, which records the options the same way.
 *
 * Turbopack's minifier cannot drop an unused `defineIntegration(fn)` call, so with `excludeTracing` it kept
 * `browserTracingIntegration` and all the code it uses. It does drop an unused arrow.
 */
export function defineIntegrationRule(): RewriteRule {
  return {
    name: 'nextjs-define-integration',
    include: { contains: ['defineIntegration'] },
    apply: ({ ast, state }) => {
      // The bundled SDK can import `defineIntegration` under another name, such as `defineIntegration$1`.
      const localNames = new Set<string>();
      for (const node of ast.body) {
        if (node.type !== 'ImportDeclaration') continue;
        for (const specifier of (node as ImportDeclarationNode).specifiers ?? []) {
          const local = specifier.local?.name;
          if (
            specifier.type === 'ImportSpecifier' &&
            exportedName(specifier.imported) === 'defineIntegration' &&
            local
          ) {
            localNames.add(local);
          }
        }
      }
      if (localNames.size === 0) return;

      walk(ast.body, node => {
        if (node.type !== 'CallExpression') return;
        const { callee, arguments: args } = node as CallExpressionNode;
        if (callee?.type !== 'Identifier' || !localNames.has(callee.name ?? '')) return;
        if (!REWRITABLE_ARGUMENTS.has(args?.[0]?.type ?? '')) return;

        state.insert(node.start, '((...__sentryArgs) => ');
        state.insert(node.end, '(...__sentryArgs))');
      });
    },
  };
}

// SWC runs after the loader and takes names only from the map it gets.
const rewriter = createCallSiteRewriter([defineIntegrationRule()], { mapNames: true });

/** Turbopack loader that runs {@link defineIntegrationRule} on the SDK's build output. */
export default createTransformLoader<unknown>(() => rewriter);
