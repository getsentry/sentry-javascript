import { stringifyForCodeInjection } from '@sentry/core';
import { parseAst } from 'rollup/parseAst';

type AstNode = {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
};

const HELPER = '_INTERNAL_createIntegration';

/**
 * Rewrites the `defineIntegration(fn, config)` calls in the SDK's build output into
 * `(...args) => _INTERNAL_createIntegration(fn, args, config)`, which records the options the same way.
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

  // Local name of the imported `defineIntegration` -> the module it was imported from.
  const importSources = new Map<string, string>();
  for (const node of ast.body as AstNode[]) {
    if (node.type !== 'ImportDeclaration') {
      continue;
    }
    for (const specifier of node.specifiers as AstNode[]) {
      const imported = specifier.imported as AstNode | undefined;
      if (specifier.type === 'ImportSpecifier' && imported?.name === 'defineIntegration') {
        importSources.set((specifier.local as AstNode).name as string, (node.source as AstNode).value as string);
      }
    }
  }

  if (importSources.size === 0) {
    return source;
  }

  const helperAliases = new Map<string, string>();
  const edits: Array<{ start: number; end: number; text: string }> = [];

  const visit = (node: unknown): void => {
    if (!isNode(node)) {
      return;
    }

    const callee = node.callee as AstNode | undefined;
    const importSource = callee?.type === 'Identifier' ? importSources.get(callee.name as string) : undefined;
    if (node.type === 'CallExpression' && importSource) {
      const [fn, config] = node.arguments as AstNode[];
      if (fn) {
        const alias = helperAliases.get(importSource) ?? `__sentryCreateIntegration${helperAliases.size}`;
        helperAliases.set(importSource, alias);
        const configArg = config ? `, ${source.slice(config.start, config.end)}` : '';
        edits.push({
          start: node.start,
          end: node.end,
          text: `((...__sentryArgs) => ${alias}(${source.slice(fn.start, fn.end)}, __sentryArgs${configArg}))`,
        });

        return;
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

  let result = source;
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    result = `${result.slice(0, start)}${text}${result.slice(end)}`;
  }

  // Appended, since imports are hoisted anyway and the lines above keep their numbers.
  for (const [importSource, alias] of helperAliases) {
    result += `\nimport { ${HELPER} as ${alias} } from ${stringifyForCodeInjection(importSource)};`;
  }

  return result;
}

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as AstNode).type === 'string';
}
