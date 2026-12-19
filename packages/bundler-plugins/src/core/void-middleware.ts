import { posix } from 'node:path';

import type {
  ArrayExpressionNode,
  BaseNode,
  CallExpressionNode,
  IdentifierNode,
  ImportDeclarationNode,
  MemberExpressionNode,
} from '../rewriter/ast';
import { isCallToMethod, walk } from '../rewriter/ast';
import { addImport } from '../rewriter/imports';
import type { RewriteRule, RewriteState } from '../rewriter/rewriter';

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

const DIRECTORY_MIDDLEWARE_FUNCTION = 'directoryMiddleware';
const WRAP_FUNCTION = '__sentryDirectoryMiddleware';
const CHANNEL_IMPORT = 'import { channel as __sentryChannel } from "node:diagnostics_channel";';

// Hono does not see a directory middleware, because Void calls it from the route handler. `honoIntegration` in
// `@sentry/server-utils` subscribes to the channel and replaces `handler` with one that has a span. Two files can
// export the same function, so the name of the span goes on a function of this file.
const WRAP_FUNCTION_CODE = `
function ${WRAP_FUNCTION}(handler, span) {
  if (typeof handler !== "function") return handler;
  const named = ${MARK_FUNCTION}((c, next) => handler(c, next), span);
  return (c, next) => {
    const message = { handler: named };
    __sentryChannel("sentry:hono:middleware").publish(message);
    return message.handler(c, next);
  };
}
`;

const MIDDLEWARE_DIR = '/middleware/';

const AUTH_MIDDLEWARE_FUNCTION = 'runVoidAuthMiddleware';
const AUTH_SPAN_NAME = 'void.auth';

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

function getSpanName(arg: BaseNode, fileNames: Map<string, string>): string | undefined {
  if (arg.type === 'Identifier') return fileNames.get((arg as IdentifierNode).name);

  let isAuthMiddleware = false;
  walk(arg, node => {
    isAuthMiddleware ||= isCallToMethod(node, AUTH_MIDDLEWARE_FUNCTION);
  });
  return isAuthMiddleware ? AUTH_SPAN_NAME : undefined;
}

function elementsOf(node: BaseNode | null | undefined): Array<BaseNode | null> {
  return node ? ((node as ArrayExpressionNode).elements ?? []) : [];
}

/**
 * Wraps the middleware in `__routingRuntime.directoryMiddleware([[file, middleware], ...], handler, notFound)`.
 * The span of a directory middleware (`routes/**\/_middleware`) has the path of the file as its name.
 */
function wrapDirectoryMiddleware(node: CallExpressionNode, state: RewriteState): boolean {
  let wrapped = false;
  for (const entry of elementsOf(node.arguments?.[0])) {
    const [file, middleware] = elementsOf(entry);
    const path = (file as { value?: unknown } | null | undefined)?.value;
    if (typeof path !== 'string' || !middleware) continue;
    state.insert(middleware.start, `${WRAP_FUNCTION}(`);
    state.insert(middleware.end, `, ${JSON.stringify(path.replace(/\.[^./]+$/, ''))})`);
    wrapped = true;
  }
  return wrapped;
}

/**
 * Void registers the middleware of an app in the modules that it generates: its own middleware, and the default
 * export of each file in `middleware/`. The rule turns off the spans of Void's own middleware. The auth middleware
 * keeps a span, because it reads the session on each request. The rule names the span of a middleware file after
 * the file, because the default export of such a file has no name. The rule also gives a span to each directory
 * middleware.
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
    let wrapped = false;
    walk(ast.body, node => {
      if (isCallToMethod(node, DIRECTORY_MIDDLEWARE_FUNCTION)) {
        wrapped = wrapDirectoryMiddleware(node, state) || wrapped;
      }
      if (!isAppUse(node)) return;
      for (const arg of node.arguments ?? []) {
        // A string is the path of the middleware.
        if (arg.type === 'Literal' || arg.type === 'SpreadElement') continue;
        const spanName = getSpanName(arg, fileNames);
        state.insert(arg.start, `${MARK_FUNCTION}(`);
        state.insert(arg.end, `, ${spanName === undefined ? 'false' : JSON.stringify(spanName)})`);
        marked = true;
      }
    });

    if (marked || wrapped) state.append(MARK_FUNCTION_CODE);
    if (wrapped) {
      addImport(state, ast, CHANNEL_IMPORT);
      state.append(WRAP_FUNCTION_CODE);
    }
  },
};
