import {
  type BaseNode,
  type CallSiteRewriter,
  createCallSiteRewriter,
  createTransformLoader,
  type RewriteRule,
  walk,
} from '@sentry/bundler-plugins/rewriter';
import type { LoaderThis } from './types';

const SDK_MODULE = '@sentry/nextjs';

type StringLiteralNode = BaseNode & { value?: unknown };
type ModuleReferenceNode = BaseNode & {
  source?: StringLiteralNode | null;
  callee?: BaseNode & { name?: string };
  arguments?: StringLiteralNode[];
};

/** The string literal that names the imported module in an import, an `export ... from` or a `require()`. */
function getModuleSpecifier(node: ModuleReferenceNode): StringLiteralNode | null | undefined {
  if (node.type === 'CallExpression') {
    return node.callee?.type === 'Identifier' && node.callee.name === 'require' ? node.arguments?.[0] : undefined;
  }
  return node.source;
}

const bunEntryRule: RewriteRule = {
  name: 'nextjs-bun-entry',
  include: { contains: [SDK_MODULE] },
  apply({ ast, state }) {
    walk(ast, node => {
      const specifier = getModuleSpecifier(node);
      if (specifier?.value === SDK_MODULE) {
        state.replace(specifier.start, specifier.end, `"${SDK_MODULE}/bun"`);
      }
    });
  },
};

// Turbopack makes a loader context for every file, so the rewriter lives here.
let rewriter: CallSiteRewriter | undefined;

const transformLoader = createTransformLoader(() => {
  // SWC runs after the loader and takes names only from the map it gets.
  rewriter ??= createCallSiteRewriter([bunEntryRule], { mapNames: true });
  return rewriter;
});

/**
 * Turbopack loader that changes imports of `@sentry/nextjs` to `@sentry/nextjs/bun` in server code.
 *
 * On Bun, `@sentry/nextjs` is external, and Bun loads its Bun entry through the `bun` export condition. Next.js only
 * copies the files of the Node.js entry into the standalone output. With its own path, the Bun entry is copied too.
 */
export default function bunEntryLoader(this: LoaderThis<unknown>, userCode: string, inputMap?: unknown): void {
  transformLoader.call(this, userCode, inputMap);
}
