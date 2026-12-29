import type { CallExpressionNode, PropertyNode } from '../rewriter/ast';
import { exportedName, isCallToMethod, walk } from '../rewriter/ast';
import { addImport } from '../rewriter/imports';
import type { RewriteRule } from '../rewriter/rewriter';

const TRACE_HEADER_FUNCTION = '__sentryTraceHeader';
const TRACE_HEADER_EXPORT = '_INTERNAL_addVoidServerTimingTraceHeader';

/**
 * Whether the Void platform serves the build. Its cache is in front of the app, and the app cannot see it. A build
 * that does not say this counts as such a build, because then the cache is also not known.
 */
function hasPlatformCache(node: CallExpressionNode): boolean {
  const options = node.arguments?.[1] as { properties?: PropertyNode[] } | undefined;
  const property = options?.properties?.find(({ key }) => exportedName(key) === 'managedDispatch');
  return (property?.value as { value?: unknown } | undefined)?.value !== false;
}

/**
 * Connects the trace of the browser to the trace of the server in the pages of a Void app. The rule turns on the
 * `Server-Timing` trace header with a function that it imports from `sdkModule`, which the app must have as a
 * dependency.
 */
export function createVoidPageTraceRule(sdkModule: string): RewriteRule {
  return {
    name: 'void-page-trace',
    include: { id: /^virtual:void-routes$/ },
    apply({ ast, state }) {
      walk(ast.body, node => {
        if (!isCallToMethod(node, '__createRoutingRuntime')) return;
        state.append(`\n${TRACE_HEADER_FUNCTION}(${hasPlatformCache(node)});\n`);
        addImport(
          state,
          ast,
          `import { ${TRACE_HEADER_EXPORT} as ${TRACE_HEADER_FUNCTION} } from ${JSON.stringify(sdkModule)};`,
        );
      });
    },
  };
}
