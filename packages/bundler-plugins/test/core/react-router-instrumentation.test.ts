import { beforeAll, describe, expect, it, vi } from 'vitest';
import { componentAnnotationRule } from '../../src/core/component-annotation-oxc';
import { reactRouterInstrumentationRule } from '../../src/core/react-router-instrumentation';
import { createCallSiteRewriter, loadParser, parseModule, type PluginContextLike } from '../../src/rewriter';

beforeAll(async () => {
  await loadParser();
});

const ID = '/app/src/main.tsx';
const SENTRY_IMPORT = "import * as __sentryReact from '@sentry/react';\n";

const withSentryReact: PluginContextLike = {
  resolve: async source => (source === '@sentry/react' ? { id: '/app/node_modules/@sentry/react/index.js' } : null),
};

async function rewrite(
  code: string,
  { id = ID, plugin = withSentryReact }: { id?: string; plugin?: PluginContextLike } = {},
): Promise<{ code: string | undefined; warn: ReturnType<typeof vi.fn>; debug: ReturnType<typeof vi.fn> }> {
  const warn = vi.fn();
  const debug = vi.fn();
  const output = await createCallSiteRewriter([reactRouterInstrumentationRule()], {
    logger: { warn, debug },
  }).transform(code, id, plugin);
  if (output) expect(() => parseModule(output.code, id)).not.toThrow();
  return { code: output?.code, warn, debug };
}

describe('reactRouterInstrumentationRule', () => {
  it('wraps a call of createBrowserRouter from react-router-dom', async () => {
    const code = "import { createBrowserRouter } from 'react-router-dom';\nconst router = createBrowserRouter(routes);";
    expect((await rewrite(code)).code).toBe(
      `${SENTRY_IMPORT}import { createBrowserRouter } from 'react-router-dom';\n` +
        'const router = (__sentryReact._INTERNAL_wrapCreateBrowserRouter || (f => f))(createBrowserRouter)(routes);',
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
        `${SENTRY_IMPORT}import { createHashRouter, createMemoryRouter } from 'react-router';`,
        'const hash = (__sentryReact._INTERNAL_wrapCreateBrowserRouter || (f => f))(createHashRouter)(routes);',
        'const memory = (__sentryReact._INTERNAL_wrapCreateMemoryRouter || (f => f))(createMemoryRouter)(routes, { initialEntries: ["/"] });',
      ].join('\n'),
    );
  });

  it('wraps a call of an aliased import', async () => {
    const code = "import { createBrowserRouter as make } from 'react-router';\nmake(routes);";
    expect((await rewrite(code)).code).toContain(
      '(__sentryReact._INTERNAL_wrapCreateBrowserRouter || (f => f))(make)(routes);',
    );
  });

  it('wraps a call through a namespace import', async () => {
    const code = "import * as ReactRouter from 'react-router-dom';\nReactRouter.createBrowserRouter(routes);";
    expect((await rewrite(code)).code).toContain(
      '(__sentryReact._INTERNAL_wrapCreateBrowserRouter || (f => f))(ReactRouter.createBrowserRouter)(routes);',
    );
  });

  it('wraps every call and adds the import once', async () => {
    const code = [
      "import { createBrowserRouter } from 'react-router-dom';",
      'export const a = createBrowserRouter(routes);',
      'export function b() { return createBrowserRouter(other); }',
    ].join('\n');
    const output = (await rewrite(code)).code as string;
    expect(
      output.split('(__sentryReact._INTERNAL_wrapCreateBrowserRouter || (f => f))(createBrowserRouter)'),
    ).toHaveLength(3);
    expect(output.split("from '@sentry/react'")).toHaveLength(2);
  });

  it('adds the import after directives', async () => {
    const code = "'use client';\nimport { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(routes);";
    expect((await rewrite(code)).code).toMatch(/^'use client';\nimport \* as __sentryReact from '@sentry\/react';\n/);
  });

  it('leaves the arguments as written', async () => {
    const routes = '[{ path: "/", element: <App />, children: [{ path: "a", lazy: () => import("./a") }] }]';
    const code = `import { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(${routes}, { basename: '/app' });`;
    expect((await rewrite(code)).code).toContain(
      `(__sentryReact._INTERNAL_wrapCreateBrowserRouter || (f => f))(createBrowserRouter)(${routes}, { basename: '/app' });`,
    );
  });

  it('runs together with component annotation on JSX in the arguments', async () => {
    const code = [
      "import { createBrowserRouter } from 'react-router-dom';",
      'function App() { return <div>app</div>; }',
      'createBrowserRouter([{ path: "/", element: <section>home</section> }]);',
    ].join('\n');
    const output = await createCallSiteRewriter([
      reactRouterInstrumentationRule(),
      componentAnnotationRule({}),
    ]).transform(code, ID, withSentryReact);
    expect(output?.code).toContain(
      '(__sentryReact._INTERNAL_wrapCreateBrowserRouter || (f => f))(createBrowserRouter)([',
    );
    expect(output?.code).toContain('<div data-sentry-component="App"');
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
    ])('for a module that the rule already rewrote, with %s', async (_name, code) => {
      const once = (await rewrite(code)).code as string;
      expect(once).toContain("import * as __sentryReact from '@sentry/react';");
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
      expect(output).toContain(
        '(__sentryReact._INTERNAL_wrapCreateBrowserRouter || (f => f))(createBrowserRouter)(routes);',
      );
      expect(output).toContain('const create = createBrowserRouter;');
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(
        `[Sentry] Could not auto-instrument createBrowserRouter (not called directly) in ${ID}.`,
      );
    });

    it('calls when @sentry/react does not resolve', async () => {
      const code = "import { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(routes);";
      const { code: output, warn, debug } = await rewrite(code, { plugin: { resolve: async () => null } });
      expect(output).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(
        `[Sentry] Could not auto-instrument createBrowserRouter() (@sentry/react is not installed) in ${ID}.`,
      );
    });

    it('calls when the bundler gives no resolver', async () => {
      const code = "import { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(routes);";
      const { code: output, warn, debug } = await rewrite(code, { plugin: {} });
      expect(output).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(
        `[Sentry] Could not auto-instrument createBrowserRouter() (the bundler cannot resolve @sentry/react) in ${ID}.`,
      );
    });
  });

  it('treats a failed resolve of @sentry/react like a module that does not resolve', async () => {
    const code = "import { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(routes);";
    const resolve = async (): Promise<null> => {
      throw new Error('resolver failed');
    };
    const { code: output, warn, debug } = await rewrite(code, { plugin: { resolve } });
    expect(output).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(
      `[Sentry] Could not auto-instrument createBrowserRouter() (@sentry/react is not installed) in ${ID}.`,
    );
  });

  it('resolves @sentry/react from the module it rewrites', async () => {
    const resolve = vi.fn(async () => ({ id: '/sentry-react.js' }));
    const code = "import { createBrowserRouter } from 'react-router-dom';\ncreateBrowserRouter(routes);";
    await rewrite(code, { plugin: { resolve } });
    expect(resolve).toHaveBeenCalledWith('@sentry/react', ID);
  });
});
