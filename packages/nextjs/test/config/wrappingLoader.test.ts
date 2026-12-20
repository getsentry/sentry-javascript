import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LoaderThis } from '../../src/config/loaders/types';
import wrappingLoader, { type WrappingLoaderOptions } from '../../src/config/loaders/wrappingLoader';

const DEFAULT_PAGE_EXTENSION_REGEX = ['tsx', 'ts', 'jsx', 'js'].join('|');

const WRAPPERS = [
  'wrapApiHandlerWithSentry',
  'wrapApiHandlerWithSentryVercelCrons',
  'wrapGetInitialPropsWithSentry',
  'wrapAppGetInitialPropsWithSentry',
  'wrapDocumentGetInitialPropsWithSentry',
  'wrapErrorGetInitialPropsWithSentry',
  'wrapGetStaticPropsWithSentry',
  'wrapGetServerSidePropsWithSentry',
  'wrapPageComponentWithSentry',
  'wrapMiddlewareWithSentry',
  'wrapServerComponentWithSentry',
  'wrapGenerationFunctionWithSentry',
  'wrapRouteHandlerWithSentry',
];

// Stands in for `@sentry/nextjs`. A wrapper returns a function that runs
// the target and says which wrapper made it, with which arguments.
const SDK_STUB = `
const sdk = { calls: [] };
function tag(name) {
  return function (target, ...args) {
    sdk.calls.push({ name, args });
    const wrapped = function (...callArgs) { return target.apply(this, callArgs); };
    wrapped.wrappedBy = name;
    wrapped.wrapperArgs = args;
    wrapped.target = target;
    return wrapped;
  };
}
for (const name of ${JSON.stringify(WRAPPERS)}) sdk[name] = tag(name);
`;

const STORAGE_STUB = `
const headers = new Headers({ 'sentry-trace': 'trace-header', baggage: 'baggage-header' });
export const workUnitAsyncStorage = { getStore: () => ({ headers }) };
`;

type Wrapped = ((...args: unknown[]) => unknown) & { wrappedBy?: string; wrapperArgs?: unknown[]; target?: Wrapped };
type Exports = Record<string, Wrapped> & { config?: { api?: Record<string, unknown> } };

let directory: string;
let moduleCount = 0;

beforeAll(() => {
  directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sentry-wrapping-loader-'));
  fs.writeFileSync(
    path.join(directory, 'sdk.mjs'),
    `${SDK_STUB}\nexport const calls = sdk.calls;\n${WRAPPERS.map(name => `export const ${name} = sdk.${name};`).join('\n')}`,
  );
  fs.writeFileSync(path.join(directory, 'sdk.cjs'), `${SDK_STUB}\nmodule.exports = sdk;`);
  fs.writeFileSync(path.join(directory, 'storage.mjs'), STORAGE_STUB);
});

afterAll(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function options(overrides: Partial<WrappingLoaderOptions> & Pick<WrappingLoaderOptions, 'wrappingTargetKind'>) {
  return {
    pagesDir: '/my/pages',
    appDir: '/my/app',
    pageExtensionRegex: DEFAULT_PAGE_EXTENSION_REGEX,
    excludeServerRoutes: [],
    vercelCronsConfig: undefined,
    nextjsRequestAsyncStorageModulePath: path.join(directory, 'storage.mjs'),
    ...overrides,
  } satisfies WrappingLoaderOptions;
}

function runLoader(
  userCode: string,
  resourcePath: string,
  loaderOptions: WrappingLoaderOptions,
  inputMap?: unknown,
): Promise<{ code: string; map: unknown }> {
  return new Promise(resolve => {
    const callback: LoaderThis<WrappingLoaderOptions>['callback'] = (_error, code, map) =>
      resolve({ code: String(code), map });
    const loaderThis = {
      addDependency: () => undefined,
      async: () => callback,
      cacheable: () => undefined,
      resourcePath,
      callback,
      getOptions: () => loaderOptions,
    } satisfies LoaderThis<WrappingLoaderOptions>;

    wrappingLoader.call(loaderThis, userCode, inputMap);
  });
}

/** Runs the code that the loader made, with the stub in place of the SDK. */
async function evaluate(code: string): Promise<Exports> {
  const isCommonJs = code.includes("require('@sentry/nextjs')");
  const file = path.join(directory, `module-${moduleCount++}.${isCommonJs ? 'cjs' : 'mjs'}`);
  fs.writeFileSync(file, code.replace(/'@sentry\/nextjs'/g, isCommonJs ? "'./sdk.cjs'" : "'./sdk.mjs'"));
  return isCommonJs ? createRequire(file)(file) : import(/* @vite-ignore */ pathToFileURL(file).href);
}

/** The calls of SDK wrappers by the ES modules that `evaluate` ran. */
async function sdkCalls(): Promise<Array<{ name: string; args: unknown[] }>> {
  const stub = await import(/* @vite-ignore */ pathToFileURL(path.join(directory, 'sdk.mjs')).href);
  return stub.calls;
}

async function wrap(
  userCode: string,
  resourcePath: string,
  overrides: Parameters<typeof options>[0],
): Promise<{ code: string; exports: Exports }> {
  const { code } = await runLoader(userCode, resourcePath, options(overrides));
  return { code, exports: await evaluate(code) };
}

describe('wrappingLoader', () => {
  describe('API routes', () => {
    it('wraps the default export with the route of the file', async () => {
      const { exports } = await wrap(
        'export default function handler(req, res) { return "response"; }',
        '/my/pages/api/users/[id].ts',
        { wrappingTargetKind: 'api-route' },
      );

      expect(exports.default?.wrappedBy).toBe('wrapApiHandlerWithSentry');
      expect(exports.default?.wrapperArgs).toEqual(['/api/users/[id]']);
      expect(exports.default?.()).toBe('response');
      expect(Object.keys(exports).sort()).toEqual(['config', 'default']);
    });

    it('gets the route from a path with backslashes, as on Windows', async () => {
      const { code } = await runLoader(
        'export default function handler(req, res) {}',
        '/my/pages/api\\index.ts',
        options({ wrappingTargetKind: 'api-route' }),
      );

      expect(code).toContain('"/api"');
    });

    it('removes the full extension when a shorter one comes first in `pageExtensions`', async () => {
      const { code } = await runLoader(
        'export default function handler(req, res) {}',
        '/my/pages/api/users.tsx',
        options({ wrappingTargetKind: 'api-route', pageExtensionRegex: 'js|ts|jsx|tsx' }),
      );

      expect(code).toContain('"/api/users"');
    });

    it('adds `externalResolver` to the config and keeps the rest', async () => {
      const { exports } = await wrap(
        'export const config = { api: { bodyParser: false }, maxDuration: 5 };\nexport default (req, res) => {};',
        '/my/pages/api/upload.ts',
        { wrappingTargetKind: 'api-route' },
      );

      expect(exports.config).toEqual({ api: { bodyParser: false, externalResolver: true }, maxDuration: 5 });
    });

    it('keeps a change that the module makes to the config after its declaration', async () => {
      const { exports } = await wrap(
        'export const config = { api: {} };\nconfig.api.bodyParser = false;\nexport default (req, res) => {};',
        '/my/pages/api/webhook.ts',
        { wrappingTargetKind: 'api-route' },
      );

      expect(exports.config).toEqual({ api: { bodyParser: false, externalResolver: true } });
    });

    it('exports a config from a route that has none', async () => {
      const { exports } = await wrap('export default (req, res) => {};', '/my/pages/api/a.ts', {
        wrappingTargetKind: 'api-route',
      });

      expect(exports.config).toEqual({ api: { externalResolver: true } });
    });

    it('adds `externalResolver` to a config that comes through `export *`', async () => {
      fs.writeFileSync(
        path.join(directory, 'shared-config.mjs'),
        'export const config = { api: { bodyParser: false } };',
      );
      const { exports } = await wrap(
        "export * from './shared-config.mjs';\nexport default (req, res) => {};",
        '/my/pages/api/a.ts',
        { wrappingTargetKind: 'api-route' },
      );

      expect(exports.config).toEqual({ api: { bodyParser: false, externalResolver: true } });
    });

    it('wraps the handler for Vercel cron monitors inside the API wrapper', async () => {
      const vercelCronsConfig = [{ path: '/api/cron', schedule: '* * * * *' }];
      const { exports } = await wrap('export default function handler() {}', '/my/pages/api/cron.ts', {
        wrappingTargetKind: 'api-route',
        vercelCronsConfig,
      });

      const cronsWrapped = exports.default?.target;
      expect(exports.default?.wrappedBy).toBe('wrapApiHandlerWithSentry');
      expect(cronsWrapped?.wrappedBy).toBe('wrapApiHandlerWithSentryVercelCrons');
      expect(cronsWrapped?.wrapperArgs).toEqual([vercelCronsConfig]);
    });

    it('leaves a default export that is not a function', async () => {
      const { exports } = await wrap('export default { not: "a handler" };', '/my/pages/api/a.ts', {
        wrappingTargetKind: 'api-route',
      });

      expect(exports.default).toEqual({ not: 'a handler' });
    });

    it('does not wrap a handler that is wrapped by hand', async () => {
      const { code } = await runLoader(
        "import { wrapApiHandlerWithSentry } from '@sentry/nextjs';\nexport default wrapApiHandlerWithSentry((req, res) => {}, '/api/a');",
        '/my/pages/api/a.ts',
        options({ wrappingTargetKind: 'api-route' }),
      );

      expect(code.match(/wrapApiHandlerWithSentry\(/g)).toHaveLength(1);
      expect(code).toContain('as config');
    });

    it('wraps a handler that is wrapped by hand for Vercel cron monitors', async () => {
      const { exports } = await wrap(
        "import { wrapApiHandlerWithSentry } from '@sentry/nextjs';\nexport default wrapApiHandlerWithSentry((req, res) => {}, '/api/cron');",
        '/my/pages/api/cron.ts',
        { wrappingTargetKind: 'api-route', vercelCronsConfig: [{ path: '/api/cron', schedule: '* * * * *' }] },
      );

      expect(exports.default?.target?.wrappedBy).toBe('wrapApiHandlerWithSentryVercelCrons');
    });

    it('wraps a function that a CommonJS module exports', async () => {
      const { exports } = await wrap(
        '"use strict";\nfunction handler(req, res) { return "response"; }\nhandler.config = { api: { bodyParser: false } };\nmodule.exports = handler;',
        '/my/pages/api/legacy.js',
        { wrappingTargetKind: 'api-route' },
      );

      expect(exports.default?.wrappedBy).toBe('wrapApiHandlerWithSentry');
      expect(exports.default?.wrapperArgs).toEqual(['/api/legacy']);
      expect(exports.default?.()).toBe('response');
      expect(exports.config).toEqual({ api: { bodyParser: false, externalResolver: true } });
    });

    it('gives each CommonJS route its own wrapper of a handler that they share', async () => {
      fs.writeFileSync(path.join(directory, 'shared-handler.cjs'), 'module.exports = function handler() {};');
      const userCode = "module.exports = require('./shared-handler.cjs');";
      const first = await wrap(userCode, '/my/pages/api/first.js', { wrappingTargetKind: 'api-route' });
      const second = await wrap(userCode, '/my/pages/api/second.js', { wrappingTargetKind: 'api-route' });
      const shared = createRequire(path.join(directory, 'index.cjs'))('./shared-handler.cjs');

      expect(first.exports.default?.wrapperArgs).toEqual(['/api/first']);
      expect(second.exports.default?.wrapperArgs).toEqual(['/api/second']);
      expect(Object.keys(shared)).toEqual([]);
    });

    it('wraps the `default` property of a CommonJS module', async () => {
      const { exports } = await wrap('exports.default = function handler() {};', '/my/pages/api/legacy.js', {
        wrappingTargetKind: 'api-route',
      });

      expect(exports.default?.wrappedBy).toBe('wrapApiHandlerWithSentry');
      expect(exports.config).toEqual({ api: { externalResolver: true } });
    });

    it('leaves a route that `excludeServerRoutes` matches', async () => {
      const userCode = 'export default function handler() {}';
      const map = { version: 3 };
      const result = await runLoader(
        userCode,
        '/my/pages/api/skip.ts',
        options({ wrappingTargetKind: 'api-route', excludeServerRoutes: ['/api/skip'] }),
        map,
      );

      expect(result).toEqual({ code: userCode, map });
    });
  });

  describe('pages', () => {
    it('wraps the component and the data fetchers', async () => {
      const { exports } = await wrap(
        `function Page() { return 'page'; }
Page.getInitialProps = () => ({ initial: true });
export default Page;
export async function getServerSideProps() { return { props: {} }; }
export const getStaticProps = async () => ({ props: {} });
export const untouched = 1;`,
        '/my/pages/blog/[slug]/index.tsx',
        { wrappingTargetKind: 'page' },
      );

      expect(exports.default?.wrappedBy).toBe('wrapPageComponentWithSentry');
      expect(exports.default?.()).toBe('page');
      const getInitialProps = (exports.default?.target as unknown as { getInitialProps: Wrapped }).getInitialProps;
      expect(getInitialProps.wrappedBy).toBe('wrapGetInitialPropsWithSentry');
      expect(exports.getServerSideProps?.wrappedBy).toBe('wrapGetServerSidePropsWithSentry');
      expect(exports.getServerSideProps?.wrapperArgs).toEqual(['/blog/[slug]']);
      expect(exports.getStaticProps?.wrappedBy).toBe('wrapGetStaticPropsWithSentry');
      expect(exports.getStaticProps?.wrapperArgs).toEqual(['/blog/[slug]']);
      expect(Object.keys(exports).sort()).toEqual(['default', 'getServerSideProps', 'getStaticProps', 'untouched']);
    });

    it.each([
      ['/my/pages/_app.tsx', 'wrapAppGetInitialPropsWithSentry'],
      ['/my/pages/_document.tsx', 'wrapDocumentGetInitialPropsWithSentry'],
      ['/my/pages/_error.tsx', 'wrapErrorGetInitialPropsWithSentry'],
    ])('wraps `getInitialProps` of %s with %s', async (resourcePath, wrapper) => {
      const { exports } = await wrap(
        'export default class App { static getInitialProps() { return {}; } }',
        resourcePath,
        { wrappingTargetKind: 'page' },
      );

      const getInitialProps = (exports.default?.target as unknown as { getInitialProps: Wrapped }).getInitialProps;
      expect(getInitialProps.wrappedBy).toBe(wrapper);
    });

    it('wraps `getInitialProps` of a component that is wrapped by hand', async () => {
      const { exports } = await wrap(
        `import { wrapPageComponentWithSentry } from '@sentry/nextjs';
function Page() {}
Page.getInitialProps = () => ({});
const wrapped = wrapPageComponentWithSentry(Page);
wrapped.getInitialProps = Page.getInitialProps;
export default wrapped;`,
        '/my/pages/index.tsx',
        { wrappingTargetKind: 'page' },
      );

      const getInitialProps = (exports.default?.target as unknown as { getInitialProps: Wrapped }).getInitialProps;
      expect(getInitialProps.wrappedBy).toBe('wrapGetInitialPropsWithSentry');
    });

    it('does not wrap a data fetcher that is wrapped by hand', async () => {
      const { code } = await runLoader(
        "import { wrapGetServerSidePropsWithSentry } from '@sentry/nextjs';\nexport const getServerSideProps = wrapGetServerSidePropsWithSentry(async () => ({ props: {} }), '/');\nexport default function Page() {}",
        '/my/pages/index.tsx',
        options({ wrappingTargetKind: 'page' }),
      );

      expect(code.match(/wrapGetServerSidePropsWithSentry\(/g)).toHaveLength(1);
    });

    it('adds no data fetcher that the page does not have', async () => {
      const { exports } = await wrap('export default function Page() {}', '/my/pages/index.tsx', {
        wrappingTargetKind: 'page',
      });

      expect(Object.keys(exports)).toEqual(['default']);
    });
  });

  describe('middleware', () => {
    const middleware = { wrappingTargetKind: 'middleware' } as const;

    it.each(['middleware', 'proxy'])('wraps a named `%s` export and adds no other export', async name => {
      const { exports } = await wrap(
        `export function ${name}(request) { return 'response'; }\nexport const config = { matcher: '/a' };`,
        `/my/${name}.ts`,
        middleware,
      );

      expect(exports[name]?.wrappedBy).toBe('wrapMiddlewareWithSentry');
      expect(exports[name]?.()).toBe('response');
      expect(exports.config).toEqual({ matcher: '/a' });
      expect(Object.keys(exports).sort()).toEqual(['config', name].sort());
    });

    it('wraps a default export', async () => {
      const { exports } = await wrap('export default function (request) {}', '/my/middleware.ts', middleware);

      expect(exports.default?.wrappedBy).toBe('wrapMiddlewareWithSentry');
      expect(Object.keys(exports)).toEqual(['default']);
    });

    it('wraps only `middleware` when the file also has a default export', async () => {
      const { exports } = await wrap(
        'export function middleware() {}\nexport default function other() {}',
        '/my/middleware.ts',
        middleware,
      );

      expect(exports.middleware?.wrappedBy).toBe('wrapMiddlewareWithSentry');
      expect(exports.default?.wrappedBy).toBeUndefined();
    });

    it('wraps a function that a CommonJS module exports', async () => {
      const { exports } = await wrap('module.exports = function middleware() {};', '/my/middleware.js', middleware);

      expect(exports.default?.wrappedBy).toBe('wrapMiddlewareWithSentry');
    });
  });

  describe('server components', () => {
    const serverComponent = { wrappingTargetKind: 'server-component' } as const;

    it('wraps the component with its route, its type and the request headers', async () => {
      const { exports } = await wrap(
        `export default async function Page(props) { return 'rendered ' + props.id; }
export const dynamic = 'force-dynamic';`,
        '/my/app/users/[id]/page.tsx',
        serverComponent,
      );

      await expect((exports.default as Wrapped)({ id: 1 })).resolves.toBe('rendered 1');
      expect(await sdkCalls()).toContainEqual({
        name: 'wrapServerComponentWithSentry',
        args: [
          {
            componentRoute: '/users/[id]',
            componentType: 'Page',
            headers: expect.any(Headers),
          },
        ],
      });
      expect(exports.dynamic).toBe('force-dynamic');
      expect(Object.keys(exports).sort()).toEqual(['default', 'dynamic']);
    });

    it('takes the component type from the file name', async () => {
      const { code } = await runLoader(
        'export default function Layout() {}',
        '/my/app/(group)/layout.tsx',
        options(serverComponent),
      );

      expect(code).toContain('componentRoute: "/(group)", componentType: "Layout"');
    });

    it('wraps the generation functions', async () => {
      const { exports } = await wrap(
        `export default function Page() {}
export async function generateMetadata() { return { title: 'a' }; }
export const generateViewport = () => ({});`,
        '/my/app/page.tsx',
        serverComponent,
      );

      expect(exports.generateMetadata?.wrappedBy).toBe('wrapGenerationFunctionWithSentry');
      expect(exports.generateMetadata?.wrapperArgs).toEqual([
        {
          componentRoute: '/',
          componentType: 'Page',
          generationFunctionIdentifier: 'generateMetadata',
          requestAsyncStorage: expect.objectContaining({ getStore: expect.any(Function) }),
        },
      ]);
      expect(exports.generateViewport?.wrappedBy).toBe('wrapGenerationFunctionWithSentry');
      expect(Object.keys(exports).sort()).toEqual(['default', 'generateMetadata', 'generateViewport']);
    });

    it('uses the shim when Next.js has no request storage module', async () => {
      const { code } = await runLoader(
        'export default function Page() {}',
        '/my/app/page.tsx',
        options({ ...serverComponent, nextjsRequestAsyncStorageModulePath: undefined, silent: true }),
      );

      expect(code).toContain('import * as __SENTRY_ASYNC_STORAGE_MODULE__ from "@sentry/nextjs/async-storage-shim";');
    });

    it('leaves a client component', async () => {
      const userCode = '/* __next_internal_client_entry_do_not_use__ default auto */ export default function Page() {}';
      const { code } = await runLoader(userCode, '/my/app/page.tsx', options(serverComponent));

      expect(code).toBe(userCode);
    });
  });

  describe('route handlers', () => {
    const routeHandler = { wrappingTargetKind: 'route-handler' } as const;
    const userCode = `export async function GET(request) { return 'get ' + request; }
const handler = request => 'handled ' + request;
export { handler as POST, handler as PUT };
export const dynamic = 'force-static';`;

    it('wraps every method with its name, the route and the request headers', async () => {
      const { code, exports } = await wrap(userCode, '/my/app/api/items/[id]/route.ts', routeHandler);

      await expect((exports.GET as Wrapped)('request')).resolves.toBe('get request');
      expect((exports.POST as Wrapped)('request')).toBe('handled request');
      expect((exports.PUT as Wrapped)('request')).toBe('handled request');
      const calls = (await sdkCalls()).filter(call => call.name === 'wrapRouteHandlerWithSentry');
      expect(calls.slice(-3)).toEqual(
        ['GET', 'POST', 'PUT'].map(method => ({
          name: 'wrapRouteHandlerWithSentry',
          args: [{ method, parameterizedRoute: '/api/items/[id]', headers: expect.any(Headers) }],
        })),
      );
      expect(code).toContain('import * as __SENTRY_ASYNC_STORAGE_MODULE__ from');
      expect(Object.keys(exports).sort()).toEqual(['GET', 'POST', 'PUT', 'dynamic']);
    });

    it('wraps the function that the module assigns to a handler after its declaration', async () => {
      const { exports } = await wrap(
        "export async function GET(request) { return 'get ' + request; }\n" +
          "const withAuth = handler => request => 'authorized ' + request;\nGET = withAuth(GET);",
        '/my/app/api/private/route.ts',
        routeHandler,
      );

      expect((exports.GET as Wrapped)('request')).toBe('authorized request');
      const calls = (await sdkCalls()).filter(call => call.name === 'wrapRouteHandlerWithSentry');
      expect(calls.at(-1)?.args).toEqual([
        { method: 'GET', parameterizedRoute: '/api/private', headers: expect.any(Headers) },
      ]);
    });

    it('wraps handlers that a destructuring pattern declares', async () => {
      const { exports } = await wrap(
        "const handlers = { GET: request => 'get ' + request, POST: request => 'post ' + request };\n" +
          'export const { GET, POST } = handlers;',
        '/my/app/api/auth/[...nextauth]/route.ts',
        routeHandler,
      );

      expect((exports.GET as Wrapped)('request')).toBe('get request');
      expect((exports.POST as Wrapped)('request')).toBe('post request');
      const calls = (await sdkCalls()).filter(call => call.name === 'wrapRouteHandlerWithSentry');
      expect(calls.slice(-2).map(call => call.args)).toEqual(
        ['GET', 'POST'].map(method => [
          { method, parameterizedRoute: '/api/auth/[...nextauth]', headers: expect.any(Headers) },
        ]),
      );
    });

    it('wraps a handler that comes through `export *`', async () => {
      fs.writeFileSync(
        path.join(directory, 'shared-handlers.mjs'),
        "export const POST = request => 'posted ' + request;\nexport const revalidate = 60;",
      );
      const { exports } = await wrap(
        "export * from './shared-handlers.mjs';\nexport const GET = request => 'get ' + request;",
        '/my/app/api/shared/route.ts',
        routeHandler,
      );

      expect((exports.POST as Wrapped)('request')).toBe('posted request');
      expect((exports.GET as Wrapped)('request')).toBe('get request');
      const calls = (await sdkCalls()).filter(call => call.name === 'wrapRouteHandlerWithSentry');
      expect(calls.slice(-2).map(call => call.args)).toEqual(
        ['POST', 'GET'].map(method => [{ method, parameterizedRoute: '/api/shared', headers: expect.any(Headers) }]),
      );
      expect(exports.revalidate).toBe(60);
      expect(exports.PUT).toBeUndefined();
    });

    it('does not wrap a handler while Next.js builds', async () => {
      vi.stubEnv('NEXT_PHASE', 'phase-production-build');
      const { exports } = await wrap(userCode, '/my/app/api/route.ts', routeHandler);

      // The source of a proxy is not the source of its target.
      expect(String(exports.GET)).toContain("return 'get ' + request;");
    });
  });

  describe('source maps', () => {
    it('gives webpack a map to the sources of the input map', async () => {
      const userCode = 'export default function handler(req, res) {}\n';
      // Maps the code to line 3 of the source, one segment at column 0.
      const inputMap = {
        version: 3,
        sources: ['/my/pages/api/a.ts'],
        sourcesContent: ['// the source\n'],
        names: [],
        mappings: 'AAEA',
      };
      const { code, map } = await runLoader(
        userCode,
        '/my/pages/api/a.ts',
        options({ wrappingTargetKind: 'api-route' }),
        inputMap,
      );

      expect(code).not.toContain('sourceMappingURL');
      expect(map).toEqual({ ...inputMap, mappings: expect.stringMatching(/^;?AAEA/) });
    });
  });
});
