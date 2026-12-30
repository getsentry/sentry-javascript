import {
  addImport,
  applyEdits,
  type BaseNode,
  type CallExpressionNode,
  collectDeclaringStatements,
  componentAnnotationRule,
  createRewriteState,
  createTransformPlugin,
  exportedName,
  isCallToMethod,
  type MemberExpressionNode,
  parseModule,
  type ProgramBody,
  type PropertyNode,
  type RewriteRule,
  type RuleContext,
  shapeFromAst,
  walk,
  wrapArrayLiteral,
} from '@sentry/bundler-plugins/rewriter';
import { type AutoInstrumentOption, resolveAutoInstrument } from '@sentry/bundler-plugins/core';
import type { ReactComponentAnnotationOptions } from '@sentry/core';
import type { Plugin } from 'vite';
import { isServerEnvironment, mentionsIdentifier, serverEntryRule } from './autoInstrumentServerEntry';
import { SDK_PACKAGE } from './tunnelRoute';

export type AutoInstrumentTargets = {
  middleware: boolean;
  globalMiddleware: boolean;
  serverEntry: boolean;
};

type TransformPluginOptions = {
  autoInstrument?: AutoInstrumentOption<AutoInstrumentTargets>;
  autoInstrumentMiddleware?: boolean;
  debug?: boolean;
  reactComponentAnnotation?: ReactComponentAnnotationOptions;
};

type WrapResult = {
  code: string;
  didWrap: boolean;
  skipped: string[];
};

/** Calls `onSite` with each middleware value in the module and the label to report it under. */
type SiteFinder = (ast: ProgramBody, onSite: (label: string, value: BaseNode) => void) => void;

const WRAPPER = 'wrapMiddlewaresWithSentry';
// The id can end in a query, e.g. the server function module `foo.tsx?tss-serverfn-split`.
const SOURCE_FILE_REGEX = /\.(ts|tsx|js|jsx|mjs|mts)(\?|$)/;
const START_MODULE = '@tanstack/react-start';
const SENTRY_GLOBAL_MIDDLEWARES = {
  requestMiddleware: 'sentryGlobalRequestMiddleware',
  functionMiddleware: 'sentryGlobalFunctionMiddleware',
};
const GLOBAL_MIDDLEWARE_KEYS = Object.keys(SENTRY_GLOBAL_MIDDLEWARES);

/** `requestMiddleware` and `functionMiddleware` properties inside a `createStart(...)` call. */
const findGlobalSites: SiteFinder = (ast, onSite) => {
  walk(ast, node => {
    if (!isCallToMethod(node, 'createStart')) return;
    walk((node as CallExpressionNode).arguments, inner => {
      const key = propertyKey(inner);
      const value = (inner as PropertyNode).value;
      if (key && value && GLOBAL_MIDDLEWARE_KEYS.includes(key)) onSite(key, value);
    });
  });
};

/** `middleware` properties, as route and handler options declare them. */
const findRouteSites: SiteFinder = (ast, onSite) => {
  walk(ast, node => {
    const value = (node as PropertyNode).value;
    if (value && propertyKey(node) === 'middleware') onSite('middleware', value);
  });
};

/** The argument of `.middleware(...)` calls, as `createServerFn()` chains make them. */
const findServerFnSites: SiteFinder = (ast, onSite) => {
  walk(ast, node => {
    const call = node as CallExpressionNode;
    const argument = call.arguments?.[0];
    if (
      argument &&
      call.callee?.type === 'MemberExpression' &&
      isCallToMethod(node, 'middleware') &&
      call.arguments?.length === 1
    ) {
      onSite('.middleware(', argument);
    }
  });
};

function propertyKey(node: BaseNode): string | undefined {
  if (node.type !== 'Property') return undefined;
  const property = node as PropertyNode;
  return property.computed || !property.value ? undefined : exportedName(property.key);
}

const TYPE_ONLY_WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'TSNonNullExpression',
]);

/** The expression inside wrappers such as `as const` and `satisfies`, which leave the value as it is. */
function unwrapTypeOnly(node: BaseNode): BaseNode {
  let current = node;
  while (TYPE_ONLY_WRAPPERS.has(current.type)) {
    const inner = (current as BaseNode & { expression?: BaseNode }).expression;
    if (!inner) break;
    current = inner;
  }
  return current;
}

/** Wraps each middleware array the finder reports, skipping values already wrapped. */
function wrapSites({ ast, id, state }: RuleContext, findSites: SiteFinder, debug: boolean): void {
  findSites(ast, (label, site) => {
    const value = unwrapTypeOnly(site);
    if (isCallToMethod(value, WRAPPER)) {
      state.report.alreadyWrapped.push(label);
      return;
    }
    if (value.type !== 'ArrayExpression') return;

    const didWrap = wrapArrayLiteral(state, value, label, names => `${WRAPPER}({ ${names.join(', ')} })`);
    if (didWrap && debug) {
      console.log(`[Sentry] Auto-wrapping ${label} in ${id}`);
    }
  });
}

function wrapStandalone(code: string, id: string, debug: boolean, findSites: SiteFinder): WrapResult {
  let ast: ProgramBody;
  try {
    ast = parseModule(code, id);
  } catch {
    return { code, didWrap: false, skipped: [] };
  }

  const state = createRewriteState(code);
  wrapSites({ ast, code, id, state }, findSites, debug);
  return {
    code: applyEdits(code, state.edits).toString(),
    didWrap: state.report.wrapped.length > 0,
    skipped: state.report.skipped,
  };
}

/**
 * Wraps global middleware arrays (requestMiddleware, functionMiddleware) in createStart() files.
 */
export function wrapGlobalMiddleware(code: string, id: string, debug: boolean): WrapResult {
  return wrapStandalone(code, id, debug, findGlobalSites);
}

/**
 * Wraps route middleware arrays in createFileRoute() files.
 */
export function wrapRouteMiddleware(code: string, id: string, debug: boolean): WrapResult {
  return wrapStandalone(code, id, debug, findRouteSites);
}

/**
 * Wraps middleware arrays in createServerFn().middleware([...]) calls.
 */
export function wrapServerFnMiddleware(code: string, id: string, debug: boolean): WrapResult {
  return wrapStandalone(code, id, debug, findServerFnSites);
}

type ObjectMember = PropertyNode & { kind?: string; method?: boolean; shorthand?: boolean };

const FUNCTION_TYPES = ['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'];

/** The object literals that a function returns itself, not through a function inside it. */
function returnedObjects(fn: BaseNode | undefined): BaseNode[] {
  if (!fn || !FUNCTION_TYPES.includes(fn.type)) return [];

  const { body } = fn as BaseNode & { body: BaseNode };
  const returned: BaseNode[] = [];
  const nested: BaseNode[] = [];
  if (body.type === 'BlockStatement') {
    walk(body, node => {
      const { argument } = node as BaseNode & { argument?: BaseNode | null };
      if (node.type === 'ReturnStatement' && argument) returned.push(argument);
      if (FUNCTION_TYPES.includes(node.type)) nested.push(node);
    });
  } else {
    returned.push(body);
  }

  return returned
    .filter(node => !nested.some(inner => inner.start < node.start && node.end <= inner.end))
    .map(unwrapTypeOnly)
    .filter(node => node.type === 'ObjectExpression');
}

/** The `createStart()` calls of a module that imports it from TanStack Start, by any local name. */
function findStartCalls(ast: ProgramBody): CallExpressionNode[] {
  const { imports, namespaces } = shapeFromAst(ast);
  const calls: CallExpressionNode[] = [];
  walk(ast.body, node => {
    if (node.type !== 'CallExpression') return;
    const callee = (node as CallExpressionNode).callee as MemberExpressionNode & { name?: string };
    const imported = imports.get(callee.name ?? '');
    const isStartCall =
      callee.type === 'MemberExpression'
        ? namespaces.get(callee.object?.name ?? '') === START_MODULE && callee.property?.name === 'createStart'
        : imported?.source === START_MODULE && imported.imported === 'createStart';
    if (isStartCall) calls.push(node);
  });
  return calls;
}

/**
 * Puts the global middlewares of the SDK first in the options that the `createStart()` factory
 * returns. A module that names one of them is left alone. TanStack Start runs a middleware once,
 * also when another module registers it again.
 */
function registerGlobalMiddlewares({ ast, id, state }: RuleContext, debug: boolean): void {
  const startCalls = findStartCalls(ast);
  if (startCalls.length === 0) return;

  if (mentionsIdentifier(ast, Object.values(SENTRY_GLOBAL_MIDDLEWARES))) {
    state.report.alreadyWrapped.push('createStart');
    return;
  }

  const registered = new Set<string>();
  for (const call of startCalls) {
    const factory = call.arguments?.[0];
    for (const options of returnedObjects(factory && unwrapTypeOnly(factory))) {
      const { properties } = options as BaseNode & { properties: ObjectMember[] };

      for (const [key, middleware] of Object.entries(SENTRY_GLOBAL_MIDDLEWARES)) {
        const property = properties.find(node => propertyKey(node) === key);

        if (!property) {
          // A spread can hold the key, and this module cannot tell.
          if (properties.some(node => node.type === 'SpreadElement')) continue;
          state.insert(options.start + 1, ` ${key}: [${middleware}],`);
        } else if (property.shorthand) {
          state.replace(property.start, property.end, `${key}: [${middleware}, ...(${key} ?? [])]`);
        } else if (property.value && property.kind === 'init' && !property.method) {
          // Inserts around the value leave the value itself to the rule that wraps its array.
          const isArray = property.value.type === 'ArrayExpression';
          state.insert(property.value.start, `[${middleware}, ...${isArray ? '' : '(('}`);
          state.insert(property.value.end, isArray ? ']' : ') ?? [])]');
        } else {
          continue;
        }
        registered.add(middleware);
      }
    }
  }

  if (registered.size > 0) {
    state.report.wrapped.push('createStart');
    addImport(state, ast, `import { ${[...registered].join(', ')} } from '${SDK_PACKAGE}';`);
  }
  if (debug) {
    console.log(`[Sentry] Registered ${[...registered].join(' and ') || 'no global middleware'} in ${id}`);
  }
}

/** Applies the `autoInstrument` option, and the deprecated option below it, to the defaults. */
export function resolveAutoInstrumentTargets(options: TransformPluginOptions): AutoInstrumentTargets {
  // TODO(v12): remove the deprecated option
  const middleware = options.autoInstrument === undefined ? (options.autoInstrumentMiddleware ?? true) : true;
  return resolveAutoInstrument(options.autoInstrument, { middleware, globalMiddleware: false, serverEntry: false });
}

const MANUAL_HINT = 'To instrument these middlewares, use wrapMiddlewaresWithSentry() manually.';

/**
 * The transform plugin of the SDK. All rules run on a module in one pass:
 *
 * - `requestMiddleware` and `functionMiddleware` arrays in `createStart()`
 * - `middleware` arrays in `createFileRoute()` route definitions
 * - `middleware` arrays in `createServerFn().middleware()` calls
 * - the global middlewares of the SDK in `createStart()`
 * - the default export of the server entry
 * - React component annotation
 *
 * Returns `undefined` when no option turns a rule on.
 */
export function makeTransformPlugin(options: TransformPluginOptions = {}): Plugin | undefined {
  const { debug = false, reactComponentAnnotation: annotation } = options;
  const autoInstrument = resolveAutoInstrumentTargets(options);

  const rule = (name: string, contains: string[], findSites: SiteFinder): RewriteRule => ({
    name,
    include: { id: SOURCE_FILE_REGEX, contains },
    apply: ctx => {
      wrapSites(ctx, findSites, debug);
      // The module may already bind the wrapper, e.g. through a re-export.
      if (ctx.state.needsImport && !collectDeclaringStatements(ctx.ast).has(WRAPPER)) {
        addImport(ctx.state, ctx.ast, `import { ${WRAPPER} } from '${SDK_PACKAGE}';`);
      }
    },
  });

  const rules = [
    ...(autoInstrument.middleware
      ? [
          rule('global-middleware', ['createStart('], findGlobalSites),
          rule('route-middleware', ['createFileRoute(', 'middleware'], findRouteSites),
          rule('server-fn-middleware', ['createServerFn', '.middleware'], findServerFnSites),
        ]
      : []),
    // After the middleware rules, which import their wrapper when an edit before them needs an import.
    ...(autoInstrument.globalMiddleware
      ? [
          {
            name: 'sentry-global-middleware',
            include: { id: SOURCE_FILE_REGEX, contains: ['createStart'], environment: isServerEnvironment },
            apply: (ctx: RuleContext) => registerGlobalMiddlewares(ctx, debug),
          },
        ]
      : []),
    ...(autoInstrument.serverEntry ? [serverEntryRule(debug)] : []),
    ...(annotation?.enabled ? [componentAnnotationRule({ ignoredComponents: annotation.ignoredComponents })] : []),
  ];

  return createTransformPlugin('vite', rules, {
    mapNames: !!annotation?.enabled,
    logger: {
      warn: message =>
        console.warn(message.includes('Could not auto-instrument') ? `${message} ${MANUAL_HINT} ` : message),
    },
  }) as Plugin | undefined;
}
