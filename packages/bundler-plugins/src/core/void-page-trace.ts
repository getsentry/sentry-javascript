import type {
  BaseNode,
  CallExpressionNode,
  IdentifierNode,
  PropertyNode,
  VariableDeclarationNode,
} from '../rewriter/ast';
import { exportedName, isCallToMethod, walk } from '../rewriter/ast';
import { addImport } from '../rewriter/imports';
import type { RewriteRule } from '../rewriter/rewriter';

// The functions that give the asset tags of a page to the renderer. All page frameworks and island pages use them.
const PAGE_ASSETS = new Set(['getPagesAssetTags', 'getIslandsAssetTags']);
const WRAP_ASSETS = '__sentryPageAssetTags';
const WRAP_ASSETS_EXPORT = '_INTERNAL_wrapVoidPageAssetTags';

const CACHE_FUNCTION = 'handleIsr';
const WRAP_RENDER = '__sentryCacheableRender';
const WRAP_RENDER_EXPORT = '_INTERNAL_wrapVoidCacheableRender';

/**
 * Whether the Void platform serves the build. Its cache is in front of the Worker, and the Worker has no cache
 * settings. A build that does not say this counts as such a build, because then the cache is also not known.
 */
function hasPlatformCache(node: BaseNode): boolean {
  const options = (node as CallExpressionNode).arguments?.[1] as { properties?: PropertyNode[] } | undefined;
  const property = options?.properties?.find(({ key }) => exportedName(key) === 'managedDispatch');
  return (property?.value as { value?: unknown } | undefined)?.value !== false;
}

/**
 * Connects the trace of the browser to the trace of the server in the pages of a Void app. The rule adds the trace
 * meta tags to the asset tags of each page, and marks the renders that Void can put into its page cache, because
 * these get no trace. It imports the functions for this from `sdkModule`, which the app must have as a dependency.
 */
export function createVoidPageTraceRule(sdkModule: string): RewriteRule {
  return {
    name: 'void-page-trace',
    // `.void/entry.ts` is the Worker entry, which has the page cache.
    include: { id: /^virtual:void-routes$|[\\/]\.void[\\/]entry\.ts$/ },
    apply({ ast, state }) {
      const pageAssets: BaseNode[] = [];
      let platformCache = true;

      walk(ast.body, node => {
        if (node.type === 'VariableDeclaration') {
          for (const { id, init } of (node as VariableDeclarationNode).declarations ?? []) {
            if (init && PAGE_ASSETS.has((id as IdentifierNode).name)) pageAssets.push(init);
          }
        } else if (isCallToMethod(node, '__createRoutingRuntime')) {
          platformCache = hasPlatformCache(node);
        } else if (isCallToMethod(node, CACHE_FUNCTION)) {
          const render = (node as CallExpressionNode).arguments?.at(-1);
          if (!render) return;
          state.insert(render.start, `${WRAP_RENDER}(`);
          state.insert(render.end, ')');
          addImport(
            state,
            ast,
            `import { ${WRAP_RENDER_EXPORT} as ${WRAP_RENDER} } from ${JSON.stringify(sdkModule)};`,
          );
        }
      });

      for (const assets of pageAssets) {
        state.insert(assets.start, `${WRAP_ASSETS}(`);
        state.insert(assets.end, `, ${platformCache})`);
        addImport(state, ast, `import { ${WRAP_ASSETS_EXPORT} as ${WRAP_ASSETS} } from ${JSON.stringify(sdkModule)};`);
      }
    },
  };
}
