import { posix } from 'node:path';

import type {
  BaseNode,
  CallExpressionNode,
  IdentifierNode,
  ImportDeclarationNode,
  MemberExpressionNode,
} from '../rewriter/ast';
import { walk } from '../rewriter/ast';
import type { RewriteRule } from '../rewriter/rewriter';

const MARK_FUNCTION = '__sentryMiddlewareSpan';

// `wrapMiddlewareWithSpan` in `@sentry/server-utils` reads the property.
const MARK_FUNCTION_CODE = `
function ${MARK_FUNCTION}(handler, span) {
  try {
    Object.defineProperty(handler, "__SENTRY_MIDDLEWARE_SPAN__", { value: span });
  } catch {}
  return handler;
}
`;

const MIDDLEWARE_DIR = '/middleware/';

/**
 * The path of a middleware file in `middleware/`, without the extension. Void also reads the directories
 * in `middleware/`, so the directory is necessary to tell `admin/index.ts` and `api/index.ts` apart.
 */
function getFileName(source: string): string {
  const path = source.replace(/\\/g, '/');
  const start = path.lastIndexOf(MIDDLEWARE_DIR);
  const { dir, name } = posix.parse(start === -1 ? posix.basename(path) : path.slice(start + MIDDLEWARE_DIR.length));
  return dir ? `${dir}/${name}` : name;
}

function isAppUse(node: BaseNode): node is CallExpressionNode {
  if (node.type !== 'CallExpression') return false;
  const callee = (node as CallExpressionNode).callee as MemberExpressionNode | undefined;
  return callee?.type === 'MemberExpression' && callee.object?.name === 'app' && callee.property?.name === 'use';
}

/**
 * Void registers the middleware of an app in the modules that it generates: its own middleware, and the default
 * export of each file in `middleware/`. The rule turns off the spans of Void's own middleware. It names the span of
 * a middleware file after the file, because the default export of such a file has no name.
 */
export const voidMiddlewareRule: RewriteRule = {
  name: 'void-middleware',
  // `.void/app.ts` is the outer app of the Node.js, Bun and Deno targets. It has the env check of Void.
  include: { id: /^virtual:void-routes$|[\\/]\.void[\\/]app\.ts$/ },
  apply({ ast, state }) {
    const fileNames = new Map<string, string>();
    for (const node of ast.body) {
      if (node.type !== 'ImportDeclaration') continue;
      const { source, specifiers = [] } = node as ImportDeclarationNode;
      const local = specifiers.find(specifier => specifier.type === 'ImportDefaultSpecifier')?.local?.name;
      if (local && typeof source?.value === 'string') fileNames.set(local, getFileName(source.value));
    }

    let marked = false;
    walk(ast.body, node => {
      if (!isAppUse(node)) return;
      for (const arg of node.arguments ?? []) {
        // A string is the path of the middleware.
        if (arg.type === 'Literal' || arg.type === 'SpreadElement') continue;
        const fileName = arg.type === 'Identifier' ? fileNames.get((arg as IdentifierNode).name) : undefined;
        state.insert(arg.start, `${MARK_FUNCTION}(`);
        state.insert(arg.end, `, ${fileName === undefined ? 'false' : JSON.stringify(fileName)})`);
        marked = true;
      }
    });

    if (marked) state.append(MARK_FUNCTION_CODE);
  },
};
