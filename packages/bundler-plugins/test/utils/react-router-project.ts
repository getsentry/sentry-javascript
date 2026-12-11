import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runInNewContext } from 'node:vm';

/** What the stub `@sentry/react` wrappers mark a router with. */
export interface StubRouter {
  kind?: string;
  routes?: unknown;
  /** For `Routes` and `useRoutes`: the name of what was wrapped, and the keys of the options. */
  original?: string;
  functions?: string[];
  wrappedBy?: string;
  /** The module of the `matchRoutes` that the wrapper received. */
  matchRoutesFrom?: string;
}

function writePackage(root: string, name: string, code: string, version = '1.0.0'): void {
  const dir = path.join(root, 'node_modules', ...name.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }));
  fs.writeFileSync(path.join(dir, 'index.js'), code);
}

/** The stub `@sentry/react` of a project, or `false` for none. */
export type StubSentryReact = { version: string; wrappers: boolean } | false;

/**
 * Creates an app with a stub `react-router-dom` and the stub `@sentry/react` that `sentryReact` describes. With
 * `wrappers`, the stub exports `wrapCreateBrowserRouter` and `wrapCreateMemoryRouter`, which mark the router
 * with their name and the module of the `matchRoutes` they received.
 * Its `src/main.js` creates a browser router and a memory router and puts them, `Routes` and `useRoutes` on
 * `globalThis.routers`.
 */
export function createReactRouterProject({
  sentryReact = { version: '10.59.0', wrappers: true },
}: { sentryReact?: StubSentryReact } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-react-router-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app', private: true }));
  writePackage(
    root,
    'react-router-dom',
    [
      'exports.createBrowserRouter = function (routes) { return { kind: "browser", routes: routes }; };',
      'exports.createMemoryRouter = function (routes) { return { kind: "memory", routes: routes }; };',
      'exports.matchRoutes = function () { return null; };',
      'exports.matchRoutes.from = "react-router-dom";',
      'exports.Routes = function Routes() { return null; };',
      'exports.useRoutes = function useRoutes() { return null; };',
      'exports.useLocation = function () {};',
      'exports.useNavigationType = function () {};',
      'exports.createRoutesFromChildren = function () {};',
      '',
    ].join('\n'),
  );
  if (sentryReact) {
    const wrappers = [
      'function wrap(name) {',
      '  return function (create, options) {',
      '    return function () {',
      '      var router = create.apply(this, arguments);',
      '      router.wrappedBy = name;',
      '      if (options && options.matchRoutes) router.matchRoutesFrom = options.matchRoutes.from;',
      '      return router;',
      '    };',
      '  };',
      '}',
      'exports.wrapCreateBrowserRouter = wrap("wrapCreateBrowserRouter");',
      'exports.wrapCreateMemoryRouter = wrap("wrapCreateMemoryRouter");',
      'function wrapRouting(name) {',
      '  return function (original, options) {',
      '    return { wrappedBy: name, original: original.name, functions: Object.keys(options || {}) };',
      '  };',
      '}',
      'exports.wrapReactRouterRouting = wrapRouting("wrapReactRouterRouting");',
      'exports.wrapUseRoutes = wrapRouting("wrapUseRoutes");',
    ];
    const code = [...(sentryReact.wrappers ? wrappers : []), 'exports.init = function () {};', ''].join('\n');
    writePackage(root, '@sentry/react', code, sentryReact.version);
  }
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(
    path.join(root, 'src', 'main.js'),
    [
      "import { createBrowserRouter } from 'react-router-dom';",
      "import * as ReactRouter from 'react-router-dom';",
      "import { Routes, useRoutes } from 'react-router-dom';",
      '',
      'globalThis.routers = {',
      "  browser: createBrowserRouter([{ path: '/' }]),",
      "  memory: ReactRouter.createMemoryRouter([{ path: '/memory' }]),",
      '  Routes: Routes,',
      '  useRoutes: useRoutes,',
      '};',
      '',
    ].join('\n'),
  );
  return root;
}

/** Runs a bundle of `src/main.js` and returns the routers it created. */
export function runAndReadRouters(code: string): Record<string, StubRouter> {
  const context: Record<string, unknown> = {};
  context.globalThis = context;
  runInNewContext(code, context);
  return context.routers as Record<string, StubRouter>;
}
