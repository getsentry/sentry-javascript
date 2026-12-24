import { beforeAll, describe, expect, it, vi } from 'vitest';
import { componentAnnotationRule } from '../../src/core/component-annotation-oxc';
import { reactRouterInstrumentationRule } from '../../src/core/react-router-instrumentation';
import type { SdkVersionCheck } from '../../src/core/sdk-version';
import { createCallSiteRewriter, loadParser, parseModule } from '../../src/rewriter';

const ID = '/app/src/main.tsx';
const BROWSER_IMPORT =
  "import { autoInstrumentCreateBrowserRouter as __sentry_autoInstrumentCreateBrowserRouter } from '@sentry/react';\n";
const MEMORY_IMPORT =
  "import { autoInstrumentCreateMemoryRouter as __sentry_autoInstrumentCreateMemoryRouter } from '@sentry/react';\n";

beforeAll(async () => {
  await loadParser();
});

async function rewrite(
  code: string,
  { id = ID, checkSdkVersion = async () => undefined }: { id?: string; checkSdkVersion?: SdkVersionCheck } = {},
): Promise<{ code: string | undefined; warn: ReturnType<typeof vi.fn>; debug: ReturnType<typeof vi.fn> }> {
  const warn = vi.fn();
  const debug = vi.fn();
  const output = await createCallSiteRewriter([reactRouterInstrumentationRule(checkSdkVersion)], {
    logger: { warn, debug },
  }).transform(code, id);
  if (output) expect(() => parseModule(output.code, id)).not.toThrow();
  return { code: output?.code, warn, debug };
}

describe('reactRouterInstrumentationRule', () => {
  it('wraps a call of createBrowserRouter from react-router-dom', async () => {
    const code = "import { createBrowserRouter } from 'react-router-dom';\nconst router = createBrowserRouter(routes);";
    expect((await rewrite(code)).code).toBe(
      `${BROWSER_IMPORT}import { createBrowserRouter } from 'react-router-dom';\n` +
        `const router = __sentry_autoInstrumentCreateBrowserRouter(createBrowserRouter)(routes);`,
    );
  });

  it('wraps createHashRouter with the browser router wrapper and createMemoryRouter with the memory router wrapper', async () => {
    const code = [
      "import { createHashRouter, createMemoryRouter } from 'react-router';",
      'const hash = createHashRouter(routes);',
      'const memory = createMemoryRouter(routes, { initialEntries: ["/"] });',
    ].join('\n');
    expect((await rewrite(code)).code).toBe(
      [
        `${BROWSER_IMPORT}${MEMORY_IMPORT}import { createHashRouter, createMemoryRouter } from 'react-router';`,
        `const hash = __sentry_autoInstrumentCreateBrowserRouter(createHashRouter)(routes);`,
        `const memory = __sentry_autoInstrumentCreateMemoryRouter(createMemoryRouter)(routes, { initialEntries: ["/"] });`,
      ].join('\n'),
    );
  });

  it('wraps a call of an aliased import', async () => {
    const code = "import { createBrowserRouter as make } from 'react-router';\nmake(routes);";
    expect((await rewrite(code)).code).toContain(`__sentry_autoInstrumentCreateBrowserRouter(make)(routes);`);
  });

  it('wraps a call through a namespace import', async () => {
    const code = "import * as ReactRouter from 'react-router-dom';\nReactRouter.createBrowserRouter(routes);";
    expect((await rewrite(code)).code).toContain(
      `__sentry_autoInstrumentCreateBrowserRouter(ReactRouter.createBrowserRouter)(routes);`,
    );
  });

  it('wraps every call and adds the import once', async () => {
    const code = [
      "import { createBrowserRouter } from 'react-router-dom';",
      'export const a = createBrowserRouter(routes);',
      'export function b() { return createBrowserRouter(other); }',
    ].join('\n');
    const output = (await rewrite(code)).code as string;
    expect(output.split(`__sentry_autoInstrumentCreateBrowserRouter(createBrowserRouter)`)).toHaveLength(3);
    expect(output.split("from '@sentry/react'")).toHaveLength(2);
  });

  it('takes the React Router functions from the module of each wrapped function', async () => {
    const code = [
      "import { Routes } from 'react-router-dom';",
      "import { useRoutes } from 'react-router';",
      'export const App = () => <Routes />;',
      'export const useApp = () => useRoutes(routes);',
    ].join('\n');
    const output = (await rewrite(code)).code as string;
    expect(output).toContain("import { matchRoutes as __sentry_matchRoutes } from 'react-router-dom';");
    expect(output).toContain("import { matchRoutes as __sentry_matchRoutes1 } from 'react-router';");
    expect(output).toContain('__sentry_autoInstrumentRoutes(Routes, { matchRoutes: __sentry_matchRoutes,');
    expect(output).toContain('__sentry_autoInstrumentUseRoutes(useRoutes, { matchRoutes: __sentry_matchRoutes1,');
  });

  it('adds the import after directives', async () => {
    const code = "'use client';\nimport { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(routes);";
    expect((await rewrite(code)).code).toMatch(
      /^'use client';\nimport \{ autoInstrumentCreateBrowserRouter as __sentry_autoInstrumentCreateBrowserRouter \} from '@sentry\/react';\n/,
    );
  });

  it('leaves the arguments as written', async () => {
    const routes = '[{ path: "/", element: <App />, children: [{ path: "a", lazy: () => import("./a") }] }]';
    const code = `import { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(${routes}, { basename: '/app' });`;
    expect((await rewrite(code)).code).toContain(
      `__sentry_autoInstrumentCreateBrowserRouter(createBrowserRouter)(${routes}, { basename: '/app' });`,
    );
  });

  it('runs together with component annotation on JSX in the arguments', async () => {
    const code = [
      "import { createBrowserRouter } from 'react-router-dom';",
      'function App() { return <div>app</div>; }',
      'createBrowserRouter([{ path: "/", element: <section>home</section> }]);',
    ].join('\n');
    const output = await createCallSiteRewriter([
      reactRouterInstrumentationRule(async () => undefined),
      componentAnnotationRule({}),
    ]).transform(code, ID);
    expect(output?.code).toContain(`__sentry_autoInstrumentCreateBrowserRouter(createBrowserRouter)([`);
    expect(output?.code).toContain('<div data-sentry-component="App"');
  });

  describe('Routes and useRoutes', () => {
    const ROUTING_IMPORTS = [
      "import { matchRoutes as __sentry_matchRoutes } from 'react-router-dom';",
      "import { useHref as __sentry_useHref } from 'react-router-dom';",
      "import { useLocation as __sentry_useLocation } from 'react-router-dom';",
      "import { UNSAFE_RouteContext as __sentry_UNSAFE_RouteContext } from 'react-router-dom';",
      "import { createRoutesFromChildren as __sentry_createRoutesFromChildren } from 'react-router-dom';",
      "import { autoInstrumentRoutes as __sentry_autoInstrumentRoutes } from '@sentry/react';",
    ].join('\n');
    const WRAPPED_ROUTES =
      'const __sentry_Routes = __sentry_autoInstrumentRoutes(Routes, { matchRoutes: __sentry_matchRoutes, ' +
      'useHref: __sentry_useHref, useLocation: __sentry_useLocation, UNSAFE_RouteContext: __sentry_UNSAFE_RouteContext, ' +
      'createRoutesFromChildren: __sentry_createRoutesFromChildren });';

    it('wraps Routes once after the imports and points every JSX element to the wrapped copy', async () => {
      const code = [
        "import { Route, Routes } from 'react-router-dom';",
        'export const App = () => <Routes><Route path="/a" element={<Routes><Route path="b" /></Routes>} /></Routes>;',
      ].join('\n');
      expect((await rewrite(code)).code).toBe(
        [
          ROUTING_IMPORTS,
          "import { Route, Routes } from 'react-router-dom';",
          WRAPPED_ROUTES,
          '',
          'export const App = () => <__sentry_Routes><Route path="/a" element={<__sentry_Routes><Route path="b" /></__sentry_Routes>} /></__sentry_Routes>;',
        ].join('\n'),
      );
    });

    it('points transformed JSX to the wrapped copy', async () => {
      const code = [
        "import { jsx } from 'react/jsx-runtime';",
        "import { Route, Routes } from 'react-router-dom';",
        'export const App = () => jsx(Routes, { children: jsx(Route, { path: "/" }) });',
      ].join('\n');
      const output = (await rewrite(code)).code as string;
      expect(output).toContain(WRAPPED_ROUTES);
      expect(output).toContain('jsx(__sentry_Routes, { children: jsx(Route, { path: "/" }) })');
    });

    it('wraps useRoutes once and points every call to the wrapped copy', async () => {
      const code = [
        "import { useRoutes } from 'react-router';",
        'export function A() { return useRoutes(a); }',
        'export function B() { return useRoutes(b); }',
      ].join('\n');
      const output = (await rewrite(code)).code as string;
      expect(output).toContain(
        'const __sentry_useRoutes = __sentry_autoInstrumentUseRoutes(useRoutes, { matchRoutes: __sentry_matchRoutes, ' +
          'useHref: __sentry_useHref, useLocation: __sentry_useLocation, UNSAFE_RouteContext: __sentry_UNSAFE_RouteContext });',
      );
      expect(output).toContain("import { useLocation as __sentry_useLocation } from 'react-router';");
      expect(output.split('__sentry_useRoutes(')).toHaveLength(3);
      expect(output.split('const __sentry_useRoutes')).toHaveLength(2);
    });

    it('wraps Routes read through a namespace import', async () => {
      const code = "import * as RR from 'react-router';\nexport const App = () => <RR.Routes />;";
      const output = (await rewrite(code)).code as string;
      expect(output).toContain('const __sentry_Routes = __sentry_autoInstrumentRoutes(RR.Routes, {');
      expect(output).toContain('export const App = () => <__sentry_Routes />;');
    });

    it('leaves a re-export as it is and says so only in debug mode', async () => {
      const code =
        "import { Routes } from 'react-router';\nexport { Routes };\nexport { useRoutes } from 'react-router';";
      const { code: output, warn, debug } = await rewrite(code);
      expect(output).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(`[Sentry] Could not auto-instrument Routes (exported) in ${ID}.`);
    });

    it('leaves a local binding of the same name alone', async () => {
      const code = [
        "import { Routes } from 'react-router';",
        'function Local({ Routes }) { return <Routes />; }',
        'export const App = () => <Routes />;',
      ].join('\n');
      const output = (await rewrite(code)).code as string;
      expect(output).toContain('function Local({ Routes }) { return <Routes />; }');
      expect(output).toContain('export const App = () => <__sentry_Routes />;');
    });
  });

  describe('leaves the module unchanged', () => {
    it.each([
      [
        'a hand wrap with a versioned wrapper',
        "import * as Sentry from '@sentry/react';\nimport { createBrowserRouter } from 'react-router-dom';\nconst create = Sentry.wrapCreateBrowserRouterV7(createBrowserRouter);\nconst router = create(routes);",
      ],
      [
        'a hand wrap with a named import',
        "import { wrapCreateMemoryRouterV6 } from '@sentry/react';\nimport { createMemoryRouter } from 'react-router';\nwrapCreateMemoryRouterV6(createMemoryRouter)(routes);",
      ],
      [
        'a hand wrap from the react-router entry of @sentry/react',
        "import { wrapCreateBrowserRouter } from '@sentry/react/react-router';\nimport { createBrowserRouter } from 'react-router';\nwrapCreateBrowserRouter(createBrowserRouter)(routes);",
      ],
      [
        'a hand wrap of Routes',
        "import * as Sentry from '@sentry/react';\nimport { Routes } from 'react-router-dom';\nconst SentryRoutes = Sentry.withSentryReactRouterV6Routing(Routes);\nexport const App = () => <SentryRoutes />;",
      ],
      [
        'a hand wrap of useRoutes',
        "import { wrapUseRoutes } from '@sentry/react';\nimport { useRoutes } from 'react-router';\nconst useSentryRoutes = wrapUseRoutes(useRoutes);",
      ],
      [
        'a hand wrap that wraps another call than the one it creates the router with',
        "import * as Sentry from '@sentry/react';\nimport { createBrowserRouter, createHashRouter } from 'react-router-dom';\nconst wrapped = Sentry.wrapCreateBrowserRouterV6(createHashRouter);\ncreateBrowserRouter(routes);",
      ],
    ])('for %s', async (_name, code) => {
      const { code: output, warn, debug } = await rewrite(code);
      expect(output).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      expect(debug).not.toHaveBeenCalled();
    });

    it.each([
      ['a function of another library', "import { createBrowserRouter } from 'other-router';\nvar x = 1;"],
      [
        'a call that a local binding shadows',
        "import { createBrowserRouter } from 'react-router';\nfunction f(createBrowserRouter) { createBrowserRouter(routes); }",
      ],
      [
        'a type-only import',
        "import type { createBrowserRouter } from 'react-router';\ntype T = typeof createBrowserRouter;",
      ],
      ['a member of another object', "import { other } from 'react-router';\nlib.createBrowserRouter(routes);"],
      ['a module without the function name', "import { useNavigate } from 'react-router';\nuseNavigate();"],
    ])('for %s', async (_name, code) => {
      const { code: output, warn, debug } = await rewrite(code);
      expect(output).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      expect(debug).not.toHaveBeenCalled();
    });

    it.each([
      ['a browser router', "import { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(routes);"],
      [
        'every kind of router',
        [
          "'use client';",
          "import { createBrowserRouter, createHashRouter, createMemoryRouter } from 'react-router';",
          'createBrowserRouter(routes);',
          'createHashRouter(routes);',
          'createMemoryRouter(routes);',
        ].join('\n'),
      ],
      [
        'Routes and useRoutes',
        [
          "import { Routes, useRoutes } from 'react-router';",
          'export const App = () => <Routes />;',
          'export const useApp = () => useRoutes(routes);',
        ].join('\n'),
      ],
    ])('for a module that the rule already rewrote, with %s', async (_name, code) => {
      const once = (await rewrite(code)).code as string;
      expect(once).toContain("from '@sentry/react';");
      const { code: twice, warn, debug } = await rewrite(once);
      expect(twice).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      expect(debug).not.toHaveBeenCalled();
    });

    it('for a module in node_modules', async () => {
      const code = "import { createBrowserRouter } from 'react-router';\ncreateBrowserRouter(routes);";
      expect((await rewrite(code, { id: '/app/node_modules/lib/index.js' })).code).toBeUndefined();
    });

    it('for a file that is not a script', async () => {
      const code = "import { createBrowserRouter } from 'react-router';\ncreateBrowserRouter(routes);";
      expect((await rewrite(code, { id: '/app/src/styles.css' })).code).toBeUndefined();
    });
  });

  describe('reports what it cannot wrap only in debug mode', () => {
    it('a function imported from the app’s own module', async () => {
      const code = "import { createBrowserRouter } from './router';\ncreateBrowserRouter(routes);";
      const { code: output, warn, debug } = await rewrite(code);
      expect(output).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(
        `[Sentry] Could not auto-instrument createBrowserRouter() imported from "./router" in ${ID}.`,
      );
    });

    it('a read that is not a call, and still wraps the calls', async () => {
      const code = [
        "import { createBrowserRouter } from 'react-router-dom';",
        'const create = createBrowserRouter;',
        'createBrowserRouter(routes);',
      ].join('\n');
      const { code: output, warn, debug } = await rewrite(code);
      expect(output).toContain(`__sentry_autoInstrumentCreateBrowserRouter(createBrowserRouter)(routes);`);
      expect(output).toContain('const create = createBrowserRouter;');
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(
        `[Sentry] Could not auto-instrument createBrowserRouter (not called directly) in ${ID}.`,
      );
    });

    it('calls when the SDK version check finds a problem', async () => {
      const code = "import { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(routes);";
      const checkSdkVersion = vi.fn(async () => 'some problem');
      const { code: output, warn, debug } = await rewrite(code, { checkSdkVersion });
      expect(output).toBeUndefined();
      expect(checkSdkVersion).toHaveBeenCalledWith('@sentry/react', 'reactRouter', 'React Router', ID, undefined);
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(
        `[Sentry] Could not auto-instrument createBrowserRouter() (some problem) in ${ID}.`,
      );
    });
  });
});
