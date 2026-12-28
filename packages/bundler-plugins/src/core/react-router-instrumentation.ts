import type { ImportedReference, ProgramBody, RewriteRule, RewriteState } from '../rewriter';
import { addImport, directivesEnd, findImportedReferences } from '../rewriter';
import type { SdkVersionCheck } from './sdk-version';

const SENTRY_REACT = '@sentry/react';
const ROUTER_MODULES = new Set(['react-router', 'react-router-dom']);
const SENTRY_MODULES = new Set([SENTRY_REACT, `${SENTRY_REACT}/react-router`]);

/** React Router function → the `@sentry/react` wrapper for it. */
const ROUTER_WRAPPERS = new Map([
  ['createBrowserRouter', 'autoInstrumentCreateBrowserRouter'],
  ['createHashRouter', 'autoInstrumentCreateBrowserRouter'],
]);

const ROUTING_FUNCTIONS = ['matchRoutes', 'useHref', 'useLocation', 'UNSAFE_RouteContext'];

/**
 * React Router component or hook → the `@sentry/react` wrapper for it and
 * the React Router exports that the wrapper needs. A new wrapper of
 * `Routes` in each render would remount the routes, so the rule wraps once
 * per module rather than at each use.
 */
const ROUTING_WRAPPERS = new Map([
  ['Routes', { wrapper: 'autoInstrumentRoutes', functions: [...ROUTING_FUNCTIONS, 'createRoutesFromChildren'] }],
  ['useRoutes', { wrapper: 'autoInstrumentUseRoutes', functions: ROUTING_FUNCTIONS }],
]);

/** A module that imports one of these was wrapped by hand or by this rule. */
const SENTRY_WRAPPERS = new Set([
  ...ROUTER_WRAPPERS.values(),
  ...[...ROUTING_WRAPPERS.values()].map(({ wrapper }) => wrapper),
  'wrapCreateBrowserRouter',
  'wrapCreateBrowserRouterV6',
  'wrapCreateBrowserRouterV7',
  'wrapCreateMemoryRouter',
  'wrapCreateMemoryRouterV6',
  'wrapCreateMemoryRouterV7',
  'wrapReactRouterRouting',
  'withSentryReactRouterV6Routing',
  'withSentryReactRouterV7Routing',
  'wrapUseRoutes',
  'wrapUseRoutesV6',
  'wrapUseRoutesV7',
]);

const SCRIPT_FILE_REGEXP = /^[^?#]*\.(?:[cm]?[jt]s|[jt]sx)(?:[?#]|$)/;
const NODE_MODULES_REGEXP = /^[^?#]*[\\/]node_modules[\\/]/;
const ROUTER_FUNCTION_REGEXP = /\b(?:create(?:Browser|Hash)Router|Routes|useRoutes)\b/;

/**
 * Wraps calls of `createBrowserRouter` and `createHashRouter` imported from
 * `react-router` or `react-router-dom` with the `@sentry/react` router
 * wrapper, and points the uses of `Routes` and `useRoutes` to a wrapped
 * copy. A memory router does not follow the URL, so its routes cannot name
 * a page load. A module that already uses a Sentry router wrapper is left
 * alone. A site that the rule cannot wrap may not need a wrapper, so the
 * rule reports it only in debug mode.
 */
export function reactRouterInstrumentationRule(checkSdkVersion: SdkVersionCheck): RewriteRule {
  return {
    name: 'react-router-instrumentation',
    include: { id: SCRIPT_FILE_REGEXP, exclude: NODE_MODULES_REGEXP, code: ROUTER_FUNCTION_REGEXP },
    apply({ ast, code, id, plugin, state }) {
      const references = findImportedReferences(
        ast,
        (module, name) =>
          ROUTER_WRAPPERS.has(name) ||
          ROUTING_WRAPPERS.has(name) ||
          (SENTRY_MODULES.has(module) && SENTRY_WRAPPERS.has(name)),
      );

      const routerReferences: ImportedReference[] = [];
      const otherReferences: ImportedReference[] = [];
      let handWrapped = false;
      for (const reference of references) {
        if (SENTRY_MODULES.has(reference.module)) {
          handWrapped ||= SENTRY_WRAPPERS.has(reference.name);
        } else if (ROUTER_MODULES.has(reference.module)) {
          routerReferences.push(reference);
        } else {
          otherReferences.push(reference);
        }
      }

      if (handWrapped) {
        state.report.alreadyWrapped.push(...routerReferences.map(label));
        return;
      }
      // The other module may re-export React Router, or a function that the
      // app wrapped by hand. Only that module can tell.
      for (const reference of otherReferences) {
        state.report.skippedDebug.push(`${label(reference)} imported from "${reference.module}"`);
      }
      if (routerReferences.length === 0) return;

      return checkSdkVersion(SENTRY_REACT, 'reactRouter', 'React Router', id, plugin).then(problem => {
        if (problem) {
          state.report.skippedDebug.push(...routerReferences.map(reference => `${label(reference)} (${problem})`));
        } else {
          wrapReferences(state, ast, code, routerReferences);
        }
      });
    },
  };
}

function label(reference: ImportedReference): string {
  return reference.call ? `${reference.name}()` : reference.name;
}

// The React Router functions that a wrapper receives come from the module
// of the wrapped function, so both use the same copy of React Router.
function wrapReferences(state: RewriteState, ast: ProgramBody, code: string, references: ImportedReference[]): void {
  const moduleSuffixes = new Map<string, string>();
  const importFrom = (module: string, name: string): string => {
    let suffix = moduleSuffixes.get(module);
    if (suffix === undefined) {
      suffix = moduleSuffixes.size ? String(moduleSuffixes.size) : '';
      moduleSuffixes.set(module, suffix);
    }
    const local = `__sentry_${name}${suffix}`;
    addImport(state, ast, `import { ${name} as ${local} } from '${module}';`);
    return local;
  };
  const importWrapper = (wrapper: string): string => {
    const local = `__sentry_${wrapper}`;
    addImport(state, ast, `import { ${wrapper} as ${local} } from '${SENTRY_REACT}';`);
    return local;
  };

  const wrappedBindings = new Map<string, string>();
  const declarations: string[] = [];
  for (const reference of references) {
    const routing = ROUTING_WRAPPERS.get(reference.name);
    if (reference.exported) {
      state.report.skippedDebug.push(`${label(reference)} (exported)`);
      continue;
    }

    if (routing) {
      const key = `${reference.module}\0${reference.name}`;
      let binding = wrappedBindings.get(key);
      if (!binding) {
        const functions = routing.functions.map(name => `${name}: ${importFrom(reference.module, name)}`);
        binding = `__sentry_${reference.name}${moduleSuffixes.get(reference.module)}`;
        const original = code.slice(reference.node.start, reference.node.end);
        const wrapper = importWrapper(routing.wrapper);
        declarations.push(`const ${binding} = ${wrapper}(${original}, { ${functions.join(', ')} });`);
        wrappedBindings.set(key, binding);
      }
      state.replace(reference.node.start, reference.node.end, binding);
      state.report.wrapped.push(label(reference));
      continue;
    }

    if (!reference.call) {
      state.report.skippedDebug.push(`${reference.name} (not called directly)`);
      continue;
    }
    state.insert(reference.node.start, `${importWrapper(ROUTER_WRAPPERS.get(reference.name) as string)}(`);
    state.insert(reference.node.end, ')');
    state.report.wrapped.push(label(reference));
  }

  if (declarations.length > 0) {
    const position = importsEnd(ast);
    state.insert(position, `\n${declarations.join('\n')}\n`);
  }
}

/** The end of the last import declaration, or of the directives. */
function importsEnd(ast: ProgramBody): number {
  let end = directivesEnd(ast);
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') end = Math.max(end, node.end);
  }
  return end;
}
