import { parseAst } from 'rollup/parseAst';

type AstNode = {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
};

type Insertion = { position: number; text: string };

const REWRITABLE_ARGUMENTS = new Set(['Identifier', 'ArrowFunctionExpression', 'FunctionExpression']);

// The SDK's build output can name a binding `hasSpansEnabled$1` when two modules declare it.
const HAS_SPANS_ENABLED_LOCAL_NAME = /^hasSpansEnabled(\$\d+)?$/;

const TRACING_EXCLUDED = 'typeof __SENTRY_TRACING__ === "boolean" && !__SENTRY_TRACING__';

/**
 * Rewrites two patterns in the SDK's build output that Turbopack's minifier keeps when tracing is excluded at build
 * time, and with them all the tracing code:
 *
 * - `defineIntegration(fn)` moves into an arrow, `(...args) => defineIntegration(fn)(...args)`, which records the
 *   options the same way. Turbopack cannot drop an unused `defineIntegration(fn)` call, but it does drop an unused
 *   arrow.
 * - `hasSpansEnabled(args)` gets the `__SENTRY_TRACING__` check that `hasSpansEnabled` starts with in front of it.
 *   Turbopack does not inline a function that has several callers, so without the check in place the code behind a
 *   `!hasSpansEnabled()` stays. The arguments are still evaluated the same way, so the result does not change.
 */
export default function defineIntegrationLoader(source: string): string {
  const hasDefineIntegration = source.includes('defineIntegration');
  const hasSpansEnabledCall = source.includes('hasSpansEnabled');
  if (!hasDefineIntegration && !hasSpansEnabledCall) {
    return source;
  }

  let ast: AstNode;
  try {
    ast = parseAst(source) as unknown as AstNode;
  } catch {
    return source;
  }

  const defineIntegrationNames = new Set<string>();
  const hasSpansEnabledNames = new Set<string>();
  for (const node of ast.body as AstNode[]) {
    if (node.type === 'FunctionDeclaration') {
      const name = (node.id as AstNode | null)?.name as string | undefined;
      if (name && HAS_SPANS_ENABLED_LOCAL_NAME.test(name)) {
        hasSpansEnabledNames.add(name);
      }
      continue;
    }

    if (node.type !== 'ImportDeclaration') {
      continue;
    }
    for (const specifier of node.specifiers as AstNode[]) {
      if (specifier.type !== 'ImportSpecifier') {
        continue;
      }
      const imported = (specifier.imported as AstNode).name as string;
      const local = (specifier.local as AstNode).name as string;
      if (imported === 'defineIntegration') {
        defineIntegrationNames.add(local);
      }
      // Chunks of the SDK import it from each other under a short name, such as `pn as hasSpansEnabled`.
      if (imported === 'hasSpansEnabled' || HAS_SPANS_ENABLED_LOCAL_NAME.test(local)) {
        hasSpansEnabledNames.add(local);
      }
    }
  }

  if (defineIntegrationNames.size === 0 && hasSpansEnabledNames.size === 0) {
    return source;
  }

  const insertions: Insertion[] = [];
  const visit = (node: unknown): void => {
    if (!isNode(node)) {
      return;
    }

    const callee = node.callee as AstNode | undefined;
    if (node.type === 'CallExpression' && callee?.type === 'Identifier') {
      const args = node.arguments as AstNode[];

      if (defineIntegrationNames.has(callee.name as string)) {
        // Moving the call into the arrow evaluates its argument on every call instead of once, which only stays the
        // same for a plain reference or an inline function.
        if (REWRITABLE_ARGUMENTS.has(args[0]?.type ?? '')) {
          insertions.push({ position: node.start, text: '((...__sentryArgs) => ' });
          insertions.push({ position: node.end, text: '(...__sentryArgs))' });
        }
      } else if (hasSpansEnabledNames.has(callee.name as string) && !args.some(arg => arg.type === 'SpreadElement')) {
        const argsSource = args.map(arg => source.slice(arg.start, arg.end)).join(', ');
        const excluded = argsSource ? `(${argsSource}, false)` : 'false';
        insertions.push({ position: node.start, text: `(${TRACING_EXCLUDED} ? ${excluded} : ` });
        insertions.push({ position: node.end, text: ')' });
      }
    }

    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        value.forEach(visit);
      } else {
        visit(value);
      }
    }
  };
  visit(ast);

  if (insertions.length === 0) {
    return source;
  }

  let result = source;
  for (const { position, text } of insertions.sort((a, b) => b.position - a.position)) {
    result = `${result.slice(0, position)}${text}${result.slice(position)}`;
  }

  return result;
}

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as AstNode).type === 'string';
}
