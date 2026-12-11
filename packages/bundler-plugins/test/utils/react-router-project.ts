import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runInNewContext } from 'node:vm';

/** What the stub `@sentry/react` wrappers mark a router with. */
export interface StubRouter {
  kind: string;
  routes: unknown;
  wrappedBy?: string;
}

function writePackage(root: string, name: string, code: string, type?: 'module'): void {
  const dir = path.join(root, 'node_modules', ...name.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js', type }));
  fs.writeFileSync(path.join(dir, 'index.js'), code);
}

/**
 * Creates an app with a stub `react-router-dom` and a stub `@sentry/react`: `current` has the router wrappers,
 * `old` is an ES module without them, and `none` leaves the package out. Its `src/main.js` creates a browser
 * router and a memory router and puts them on `globalThis.routers`.
 */
export function createReactRouterProject({
  sentryReact = 'current',
}: { sentryReact?: 'current' | 'old' | 'none' } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-react-router-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app', private: true }));
  writePackage(
    root,
    'react-router-dom',
    [
      'exports.createBrowserRouter = function (routes) { return { kind: "browser", routes: routes }; };',
      'exports.createMemoryRouter = function (routes) { return { kind: "memory", routes: routes }; };',
      '',
    ].join('\n'),
  );
  if (sentryReact === 'old') {
    writePackage(root, '@sentry/react', 'export function init() {}\n', 'module');
  }
  if (sentryReact === 'current') {
    writePackage(
      root,
      '@sentry/react',
      [
        'function wrap(name) {',
        '  return function (create) {',
        '    return function () { var router = create.apply(this, arguments); router.wrappedBy = name; return router; };',
        '  };',
        '}',
        'exports._INTERNAL_wrapCreateBrowserRouter = wrap("_INTERNAL_wrapCreateBrowserRouter");',
        'exports._INTERNAL_wrapCreateMemoryRouter = wrap("_INTERNAL_wrapCreateMemoryRouter");',
        '',
      ].join('\n'),
    );
  }
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(
    path.join(root, 'src', 'main.js'),
    [
      "import { createBrowserRouter } from 'react-router-dom';",
      "import * as ReactRouter from 'react-router-dom';",
      '',
      'globalThis.routers = {',
      "  browser: createBrowserRouter([{ path: '/' }]),",
      "  memory: ReactRouter.createMemoryRouter([{ path: '/memory' }]),",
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
