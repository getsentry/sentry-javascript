import { readFile } from 'node:fs/promises';
import { parseSemver } from '@sentry/core';
import type { ImportedReference, ProgramBody, RewriteRule, RewriteState } from '../rewriter';
import { addImport, directivesEnd, findImportedReferences } from '../rewriter';

const SENTRY_REACT = '@sentry/react';
const ROUTER_MODULES = new Set(['react-router', 'react-router-dom']);
const SENTRY_MODULES = new Set([SENTRY_REACT, `${SENTRY_REACT}/react-router`]);

/**
 * React Router function → the `@sentry/react` wrapper for it. With a React
 * Router integration in `Sentry.init`, the wrappers follow it. Without
 * one, they use the `matchRoutes` the rule passes to name the spans of
 * `browserTracingIntegration()`.
 */
const ROUTER_WRAPPERS = new Map([
  ['createBrowserRouter', 'wrapCreateBrowserRouter'],
  ['createHashRouter', 'wrapCreateBrowserRouter'],
  ['createMemoryRouter', 'wrapCreateMemoryRouter'],
]);

/**
 * React Router component or hook → the `@sentry/react` wrapper for it and
 * the React Router functions the wrapper calls without an integration.
 * These wrappers keep state across renders, so the rule wraps each once
 * per module rather than at each use.
 */
const ROUTING_WRAPPERS = new Map([
  [
    'Routes',
    {
      wrapper: 'wrapReactRouterRouting',
      functions: ['useLocation', 'useNavigationType', 'createRoutesFromChildren', 'matchRoutes'],
    },
  ],
  ['useRoutes', { wrapper: 'wrapUseRoutes', functions: ['useLocation', 'useNavigationType', 'matchRoutes'] }],
]);

/** A module that imports one of these was wrapped by hand or by this rule. */
const SENTRY_WRAPPERS = new Set([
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

/** The first `@sentry/react` release with the unversioned wrappers. */
const MIN_VERSION = { major: 10, minor: 59, patch: 0 };
const MIN_VERSION_TEXT = `${MIN_VERSION.major}.${MIN_VERSION.minor}.${MIN_VERSION.patch}`;

const SCRIPT_FILE_REGEXP = /^[^?#]*\.(?:[cm]?[jt]s|[jt]sx)(?:[?#]|$)/;
const NODE_MODULES_REGEXP = /^[^?#]*[\\/]node_modules[\\/]/;
const ROUTER_FUNCTION_REGEXP = /\b(?:create(?:Browser|Hash|Memory)Router|Routes|useRoutes)\b/;

/**
 * Wraps calls of `createBrowserRouter`, `createHashRouter` and
 * `createMemoryRouter` imported from `react-router` or `react-router-dom`
 * with the `@sentry/react` router wrapper, and points the uses of `Routes`
 * and `useRoutes` to a wrapped copy. A module that already uses a Sentry
 * router wrapper is left alone. The rule is on by default, so it reports
 * the sites it cannot wrap only in debug mode.
 */
export function reactRouterInstrumentationRule(): RewriteRule {
  // Resolved `package.json` path → its version, read once per build.
  const versions = new Map<string, Promise<string | undefined>>();
  const readVersion = (path: string): Promise<string | undefined> => {
    let version = versions.get(path);
    if (!version) {
      version = readFile(path, 'utf8')
        .then(json => (JSON.parse(json) as { version?: unknown }).version)
        .then(
          parsed => (typeof parsed === 'string' ? parsed : undefined),
          () => undefined,
        );
      versions.set(path, version);
    }
    return version;
  };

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

      // An app without `@sentry/react`, or with one that lacks the
      // wrappers, would fail to build with the import.
      if (!plugin?.resolve) {
        skipAll(state, routerReferences, `the bundler cannot resolve ${SENTRY_REACT}`);
        return;
      }
      return plugin
        .resolve(`${SENTRY_REACT}/package.json`, id)
        .catch(() => null)
        .then(async resolved => {
          if (!resolved) {
            skipAll(state, routerReferences, `${SENTRY_REACT} is not installed`);
            return;
          }
          const version = await readVersion(resolved.id.replace(/[?#].*$/, ''));
          if (!version) {
            skipAll(state, routerReferences, `the version of ${SENTRY_REACT} is unknown`);
            return;
          }
          if (!isSupported(version)) {
            skipAll(state, routerReferences, `${SENTRY_REACT} ${version} is older than ${MIN_VERSION_TEXT}`);
            return;
          }
          wrapReferences(state, ast, code, routerReferences);
        });
    },
  };
}

/** Prereleases of the minimum version count as supported. */
function isSupported(version: string): boolean {
  const { major, minor, patch } = parseSemver(version);
  if (major === undefined || minor === undefined || patch === undefined) return false;
  if (major !== MIN_VERSION.major) return major > MIN_VERSION.major;
  if (minor !== MIN_VERSION.minor) return minor > MIN_VERSION.minor;
  return patch >= MIN_VERSION.patch;
}

function label(reference: ImportedReference): string {
  return reference.call ? `${reference.name}()` : reference.name;
}

function skipAll(state: RewriteState, references: ImportedReference[], reason: string): void {
  state.report.skippedDebug.push(...references.map(reference => `${label(reference)} (${reason})`));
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
    const matchRoutes = importFrom(reference.module, 'matchRoutes');
    state.insert(reference.node.start, `${importWrapper(ROUTER_WRAPPERS.get(reference.name) as string)}(`);
    state.insert(reference.node.end, `, { matchRoutes: ${matchRoutes} })`);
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
