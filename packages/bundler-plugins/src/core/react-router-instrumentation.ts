import type { ImportedReference, ProgramBody, RewriteRule, RewriteState } from '../rewriter';
import { addImport, findImportedReferences } from '../rewriter';

const SENTRY_REACT = '@sentry/react';
const ROUTER_MODULES = new Set(['react-router', 'react-router-dom']);
const SENTRY_MODULES = new Set([SENTRY_REACT, `${SENTRY_REACT}/react-router`]);
const NAMESPACE = '__sentryReact';

/**
 * React Router function → the `@sentry/react` wrapper for it. The wrapper
 * takes the React Router version from the integration in `Sentry.init`.
 */
const ROUTER_WRAPPERS = new Map([
  ['createBrowserRouter', '_INTERNAL_wrapCreateBrowserRouter'],
  ['createHashRouter', '_INTERNAL_wrapCreateBrowserRouter'],
  ['createMemoryRouter', '_INTERNAL_wrapCreateMemoryRouter'],
]);

/** A module that imports one of these was wrapped by hand or by this rule. */
const SENTRY_WRAPPERS = new Set([
  ...ROUTER_WRAPPERS.values(),
  'wrapCreateBrowserRouter',
  'wrapCreateBrowserRouterV6',
  'wrapCreateBrowserRouterV7',
  'wrapCreateMemoryRouter',
  'wrapCreateMemoryRouterV6',
  'wrapCreateMemoryRouterV7',
]);

const SCRIPT_FILE_REGEXP = /^[^?#]*\.(?:[cm]?[jt]s|[jt]sx)(?:[?#]|$)/;
const NODE_MODULES_REGEXP = /^[^?#]*[\\/]node_modules[\\/]/;
const ROUTER_FUNCTION_REGEXP = /\bcreate(?:Browser|Hash|Memory)Router\b/;

/**
 * Wraps calls of `createBrowserRouter`, `createHashRouter` and
 * `createMemoryRouter` imported from `react-router` or `react-router-dom`
 * with the `@sentry/react` router wrapper. A module that already uses a
 * Sentry router wrapper is left alone. The rule is on by default, so it
 * reports the sites it cannot wrap only in debug mode.
 */
export function reactRouterInstrumentationRule(): RewriteRule {
  return {
    name: 'react-router-instrumentation',
    include: { id: SCRIPT_FILE_REGEXP, exclude: NODE_MODULES_REGEXP, code: ROUTER_FUNCTION_REGEXP },
    apply({ ast, id, plugin, state }) {
      const references = findImportedReferences(
        ast,
        (module, name) => ROUTER_WRAPPERS.has(name) || (SENTRY_MODULES.has(module) && SENTRY_WRAPPERS.has(name)),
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

      // An app without `@sentry/react` would fail to build with the import.
      if (!plugin?.resolve) {
        skipAll(state, routerReferences, `the bundler cannot resolve ${SENTRY_REACT}`);
        return;
      }
      return plugin
        .resolve(SENTRY_REACT, id)
        .catch(() => null)
        .then(resolved => {
          if (resolved) {
            wrapCalls(state, ast, routerReferences);
          } else {
            skipAll(state, routerReferences, `${SENTRY_REACT} is not installed`);
          }
        });
    },
  };
}

function label(reference: ImportedReference): string {
  return reference.call ? `${reference.name}()` : reference.name;
}

function skipAll(state: RewriteState, references: ImportedReference[], reason: string): void {
  state.report.skippedDebug.push(...references.map(reference => `${label(reference)} (${reason})`));
}

function wrapCalls(state: RewriteState, ast: ProgramBody, references: ImportedReference[]): void {
  for (const reference of references) {
    if (!reference.call) {
      state.report.skippedDebug.push(`${reference.name} (not called directly)`);
      continue;
    }
    const wrapper = ROUTER_WRAPPERS.get(reference.name) as string;
    // A namespace read of an export that an older `@sentry/react` lacks
    // gives `undefined` where a named import fails the build.
    state.insert(reference.node.start, `(${NAMESPACE}.${wrapper} || (f => f))(`);
    state.insert(reference.node.end, ')');
    addImport(state, ast, `import * as ${NAMESPACE} from '${SENTRY_REACT}';`);
    state.report.wrapped.push(label(reference));
  }
}
