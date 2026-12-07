import { parseAst } from 'rollup/parseAst';

type AstNode = {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
};

const REWRITABLE_ARGUMENTS = new Set(['Identifier', 'ArrowFunctionExpression', 'FunctionExpression']);

/**
 * Moves the `defineIntegration(fn)` calls in the SDK's build output into an arrow,
 * `(...args) => defineIntegration(fn)(...args)`, which records the options the same way.
 *
 * Turbopack's minifier cannot drop an unused `defineIntegration(fn)` call, so with `excludeTracing` it kept
 * `browserTracingIntegration` and all the code it uses. It does drop an unused arrow.
 */
export default function defineIntegrationLoader(source: string): string {
  if (!source.includes('defineIntegration')) {
    return source;
  }

  let ast: AstNode;
  try {
    ast = parseAst(source) as unknown as AstNode;
  } catch {
    return source;
  }

  // The bundled SDK can import `defineIntegration` under another name, such as `defineIntegration$1`.
  const localNames = new Set<string>();
  for (const node of ast.body as AstNode[]) {
    if (node.type !== 'ImportDeclaration') {
      continue;
    }
    for (const specifier of node.specifiers as AstNode[]) {
      const imported = specifier.imported as AstNode | undefined;
      if (specifier.type === 'ImportSpecifier' && imported?.name === 'defineIntegration') {
        localNames.add((specifier.local as AstNode).name as string);
      }
    }
  }

  if (localNames.size === 0) {
    return source;
  }

  const calls: AstNode[] = [];
  const visit = (node: unknown): void => {
    if (!isNode(node)) {
      return;
    }

    const callee = node.callee as AstNode | undefined;
    if (node.type === 'CallExpression' && callee?.type === 'Identifier' && localNames.has(callee.name as string)) {
      // Moving the call into the arrow evaluates its argument on every call instead of once, which only stays the same
      // for a plain reference or an inline function.
      if (REWRITABLE_ARGUMENTS.has((node.arguments as AstNode[])[0]?.type ?? '')) {
        calls.push(node);
      }

      return;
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

  let result = source;
  for (const { start, end } of calls.sort((a, b) => b.start - a.start)) {
    result = `${result.slice(0, start)}((...__sentryArgs) => ${source.slice(start, end)}(...__sentryArgs))${result.slice(end)}`;
  }

  return result;
}

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as AstNode).type === 'string';
}
