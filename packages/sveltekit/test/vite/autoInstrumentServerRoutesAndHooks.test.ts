import { parseModule } from '@sentry/bundler-plugins/rewriter';
import type { Plugin } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeAutoInstrumentationPlugin } from '../../src/vite/autoInstrument';
import type { ResolvedKitConfig } from '../../src/vite/kitConfig';

type TransformResult = { code: string; map: unknown } | null;

interface Node {
  type: string;
  [key: string]: any;
}

const SDK_IMPORT = "import * as __SENTRY_SVELTEKIT__ from '@sentry/sveltekit';";
const SEQUENCE_IMPORT = "import { sequence as __SENTRY_SEQUENCE__ } from '@sveltejs/kit/hooks';";

function makePlugin(
  selection: { serverRoute?: boolean; serverHooks?: boolean; clientHooks?: boolean },
  kitConfig: ResolvedKitConfig = {},
): Plugin | undefined {
  return makeAutoInstrumentationPlugin({
    debug: false,
    load: false,
    serverLoad: false,
    ...selection,
    getKitConfig: async () => kitConfig,
  });
}

function transform(
  plugin: Plugin | undefined,
  id: string,
  code: string,
  context: Record<string, unknown> = {},
): Promise<TransformResult> {
  // @ts-expect-error this exists and is callable
  const handler = plugin.transform.handler ?? plugin.transform;
  return handler.call(context, code, id);
}

/** The last value the module gives each top-level binding, by name. */
function topLevelInits(program: { body: Node[] }): Map<string, Node> {
  const inits = new Map<string, Node>();
  for (const node of program.body) {
    const assignment = node.type === 'ExpressionStatement' ? node.expression : undefined;
    if (assignment?.type === 'AssignmentExpression' && assignment.left.type === 'Identifier') {
      inits.set(assignment.left.name, assignment.right);
    }
    const declaration = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === 'Identifier') inits.set(declarator.id.name, declarator.init);
    }
  }
  return inits;
}

/** The local binding a module exports as `name`, or `undefined`. */
function exportedLocal(program: { body: Node[] }, name: string): string | undefined {
  for (const node of program.body) {
    if (node.type !== 'ExportNamedDeclaration' || node.source) continue;
    for (const specifier of node.specifiers ?? []) {
      if ((specifier.exported.name ?? specifier.exported.value) === name) return specifier.local.name;
    }
    const declarations = node.declaration?.declarations ?? [];
    if (declarations.some((declarator: Node) => declarator.id.name === name) || node.declaration?.id?.name === name) {
      return name;
    }
  }
  return undefined;
}

function isSdkCall(node: Node | undefined, method: string): boolean {
  return (
    node?.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    node.callee.object.name === '__SENTRY_SVELTEKIT__' &&
    node.callee.property.name === method
  );
}

/**
 * Asserts that `result` parses and exports as `name` a binding set to the
 * route wrapper.
 *
 * @returns the argument passed to `wrapServerRouteWithSentry`
 */
function expectWrappedRoute(result: TransformResult, id: string, name: string): string {
  expect(result).not.toBeNull();
  expect(result!.code).toContain(SDK_IMPORT);
  const program = parseModule(result!.code, id) as unknown as { body: Node[] };
  const local = exportedLocal(program, name);
  expect(local).toMatch(/^__SENTRY_WRAPPED_/);

  const init = topLevelInits(program).get(local!);
  expect(init?.type).toBe('ConditionalExpression');
  expect(isSdkCall(init!.consequent, 'wrapServerRouteWithSentry')).toBe(true);
  const target = init!.consequent.arguments[0].name;
  expect(init!.test.left.argument.name).toBe(target);
  expect(init!.alternate.name).toBe(target);
  return target;
}

describe('server route rule', () => {
  const PATH = 'src/routes/api/+server.ts';

  it.each([
    ['inline arrow function', 'export const GET = async () => new Response();', 'GET', 'GET'],
    ['inline function declaration', 'export async function POST() { return new Response(); }', 'POST', 'POST'],
    ['let declaration', 'export let PUT = () => new Response();', 'PUT', 'PUT'],
    ['fallback handler', 'export const fallback = () => new Response();', 'fallback', 'fallback'],
    ['local exported by specifier', 'const handler = () => {};\nexport { handler as PATCH };', 'PATCH', 'handler'],
    ['string literal name', 'const handler = () => {};\nexport { handler as "HEAD" };', 'HEAD', 'handler'],
    [
      'imported binding exported again',
      "import { OPTIONS } from './shared';\nexport { OPTIONS };",
      'OPTIONS',
      'OPTIONS',
    ],
    ['re-export', "export { DELETE } from './shared';", 'DELETE', '__SENTRY_REEXPORT_DELETE__'],
    ['aliased re-export', "export { remove as DELETE } from './shared';", 'DELETE', '__SENTRY_REEXPORT_DELETE__'],
    ['destructured binding', 'export const { GET, other } = handlers;', 'GET', 'GET'],
    ['value that may be undefined', 'export const GET = dev ? handler : undefined;', 'GET', 'GET'],
  ])('wraps a handler (%s)', async (_, code, name, target) => {
    const result = await transform(makePlugin({ serverRoute: true }), PATH, code);
    expect(expectWrappedRoute(result, PATH, name)).toBe(target);
  });

  it.each(['+server.js', '+server.mjs', '+server.mts'])('wraps a handler in a %s file', async file => {
    const path = `src/routes/${file}`;
    const result = await transform(makePlugin({ serverRoute: true }), path, 'export const GET = () => {};');
    expectWrappedRoute(result, path, 'GET');
  });

  it('wraps each method of one handler exported under two names', async () => {
    const code = 'const handler = () => {};\nexport { handler as GET, handler as POST };';
    const result = await transform(makePlugin({ serverRoute: true }), PATH, code);
    expect(expectWrappedRoute(result, PATH, 'GET')).toBe('handler');
    expect(expectWrappedRoute(result, PATH, 'POST')).toBe('handler');
  });

  it('keeps the other exports of the module', async () => {
    const code = 'export const prerender = false;\nexport const GET = () => {}, config = {};';
    const result = await transform(makePlugin({ serverRoute: true }), PATH, code);
    expectWrappedRoute(result, PATH, 'GET');
    expect(result!.code).toContain('export const prerender = false;');
    expect(result!.code).toContain('export { __SENTRY_WRAPPED_GET__ as GET, config };');
  });

  it.each([
    [
      'inline',
      "import { wrapServerRouteWithSentry } from '@sentry/sveltekit';\nexport const GET = wrapServerRouteWithSentry(async () => new Response());",
    ],
    [
      'through a namespace',
      "import * as Sentry from '@sentry/sveltekit';\nexport const GET = Sentry.wrapServerRouteWithSentry(async () => new Response());",
    ],
    [
      'by specifier',
      "import { wrapServerRouteWithSentry } from '@sentry/sveltekit';\nconst get = wrapServerRouteWithSentry(async () => new Response());\nexport { get as GET };",
    ],
  ])('leaves a handler the user wrapped by hand alone (%s)', async (_, code) => {
    expect(await transform(makePlugin({ serverRoute: true }), PATH, code)).toBeNull();
  });

  it('wraps only the handlers the user did not wrap by hand', async () => {
    const code = [
      "import { wrapServerRouteWithSentry } from '@sentry/sveltekit';",
      'export const GET = wrapServerRouteWithSentry(async () => new Response());',
      'export const POST = async () => new Response();',
    ].join('\n');
    const result = await transform(makePlugin({ serverRoute: true }), PATH, code);
    expectWrappedRoute(result, PATH, 'POST');
    expect(result!.code).toContain('export const GET = wrapServerRouteWithSentry(');
  });

  it('does not wrap a handler that only `export *` gives', async () => {
    const code = "export * from './handlers';\nexport const POST = () => {};";
    const result = await transform(makePlugin({ serverRoute: true }), PATH, code);
    expectWrappedRoute(result, PATH, 'POST');
    expect(result!.code).not.toContain('__SENTRY_STAR_');
  });

  it.each([
    'export const prerender = true;',
    "export * from './handlers';",
    'const GET = () => {};\nexport { GET as other };',
    "export type { GET } from './types';",
    'export const get = () => {};',
    'module.exports.GET = () => {};',
  ])('does not transform a module without a handler export: %s', async code => {
    expect(await transform(makePlugin({ serverRoute: true }), PATH, code)).toBeNull();
  });

  it.each(['src/routes/+page.server.ts', 'src/routes/server.ts', 'src/routes/my+server.ts', 'src/+server.ts?raw'])(
    'does not transform %s',
    async path => {
      expect(await transform(makePlugin({ serverRoute: true }), path, 'export const GET = () => {};')).toBeNull();
    },
  );

  it('does not transform a module in the client environment', async () => {
    const result = await transform(makePlugin({ serverRoute: true }), PATH, 'export const GET = () => {};', {
      environment: { name: 'client' },
    });
    expect(result).toBeNull();
  });

  it('wraps handlers in the `ssr` environment', async () => {
    const result = await transform(makePlugin({ serverRoute: true }), PATH, 'export const GET = () => {};', {
      environment: { name: 'ssr' },
    });
    expectWrappedRoute(result, PATH, 'GET');
  });

  it.each([[{ tracing: { server: true } }], [{ experimental: { tracing: { server: true } } }]])(
    'does not transform a module when SvelteKit native server tracing is enabled: %j',
    async kitConfig => {
      const plugin = makePlugin({ serverRoute: true }, kitConfig);
      // @ts-expect-error this exists and is callable
      await plugin.configResolved({ build: { ssr: true } });
      expect(await transform(plugin, PATH, 'export const GET = () => {};')).toBeNull();
    },
  );

  it('wraps handlers when SvelteKit native server tracing is off', async () => {
    const plugin = makePlugin({ serverRoute: true }, { tracing: { server: false } });
    // @ts-expect-error this exists and is callable
    await plugin.configResolved({ build: { ssr: true } });
    expectWrappedRoute(await transform(plugin, PATH, 'export const GET = () => {};'), PATH, 'GET');
  });

  it('does not transform a module when the `serverRoute` option is `false`', async () => {
    const plugin = makePlugin({ serverRoute: false, clientHooks: true });
    expect(await transform(plugin, PATH, 'export const GET = () => {};')).toBeNull();
  });

  it('has Vite call the hook only for route files when no hooks rule is enabled', () => {
    const plugin = makePlugin({ serverRoute: true });
    expect((plugin?.transform as unknown as { filter: { id: RegExp[] } }).filter.id).toHaveLength(1);
  });
});

/**
 * Asserts that `result` parses and exports as `handle` a binding that puts
 * `sentryHandle()` first.
 *
 * @returns the user's handle that the binding wraps
 */
function expectWrappedHandle(result: TransformResult, id: string): string {
  expect(result).not.toBeNull();
  expect(result!.code).toContain(SDK_IMPORT);
  expect(result!.code).toContain(SEQUENCE_IMPORT);
  const program = parseModule(result!.code, id) as unknown as { body: Node[] };
  const init = topLevelInits(program).get(exportedLocal(program, 'handle')!);

  expect(init?.type).toBe('ConditionalExpression');
  const target = init!.test.left.name;
  expect(isSdkCall(init!.consequent, '_INTERNAL_autoSentryHandle')).toBe(true);
  expect(init!.alternate.callee.name).toBe('__SENTRY_SEQUENCE__');
  expect(init!.alternate.arguments).toHaveLength(2);
  expect(isSdkCall(init!.alternate.arguments[0], '_INTERNAL_autoSentryHandle')).toBe(true);
  expect(init!.alternate.arguments[1].name).toBe(target);
  return target;
}

/** @returns the user's handler that the exported `handleError` wraps */
function expectWrappedHandleError(result: TransformResult, id: string): string {
  expect(result).not.toBeNull();
  expect(result!.code).toContain(SDK_IMPORT);
  const program = parseModule(result!.code, id) as unknown as { body: Node[] };
  const init = topLevelInits(program).get(exportedLocal(program, 'handleError')!);

  expect(isSdkCall(init, 'handleErrorWithSentry')).toBe(true);
  expect(init!.arguments).toHaveLength(1);
  return init!.arguments[0].name;
}

/** Asserts that the module exports `hook` as a binding set to `call` alone. */
function expectAddedHook(result: TransformResult, id: string, hook: string, call: string): void {
  expect(result).not.toBeNull();
  const program = parseModule(result!.code, id) as unknown as { body: Node[] };
  const init = topLevelInits(program).get(exportedLocal(program, hook)!);
  expect(isSdkCall(init, call)).toBe(true);
  expect(init!.arguments).toHaveLength(0);
}

describe('server hooks rule', () => {
  const PATH = '/app/src/hooks.server.ts';
  const HANDLE_ERROR = 'export const handleError = ({ error }) => console.error(error);';

  it.each([
    [
      'sequence call',
      "import { sequence } from '@sveltejs/kit/hooks';\nexport const handle = sequence(a, b);",
      'handle',
    ],
    ['function declaration', 'export async function handle({ event, resolve }) { return resolve(event); }', 'handle'],
    ['arrow function', 'export const handle = ({ event, resolve }) => resolve(event);', 'handle'],
    ['other value', 'export const handle = makeHandle();', 'handle'],
    ['local exported by specifier', 'const myHandle = makeHandle();\nexport { myHandle as handle };', 'myHandle'],
    ['re-export', "export { handle } from './handle';", '__SENTRY_REEXPORT_handle__'],
    ['export *', "export * from './hooks';", '__SENTRY_STAR_handle__'],
  ])('puts `sentryHandle()` first in `handle` (%s)', async (_, code, target) => {
    const result = await transform(makePlugin({ serverHooks: true }), PATH, `${code}\n${HANDLE_ERROR}`);
    expect(expectWrappedHandle(result, PATH)).toBe(target);
  });

  it('adds `handle` when the module exports none', async () => {
    const result = await transform(makePlugin({ serverHooks: true }), PATH, HANDLE_ERROR);
    expectAddedHook(result, PATH, 'handle', '_INTERNAL_autoSentryHandle');
    expect(result!.code).not.toContain(SEQUENCE_IMPORT);
  });

  it('adds `handle` under a private name when the module has a local `handle`', async () => {
    const code = `const handle = 1;\nexport { handle as other };\n${HANDLE_ERROR}`;
    const result = await transform(makePlugin({ serverHooks: true }), PATH, code);
    expectAddedHook(result, PATH, 'handle', '_INTERNAL_autoSentryHandle');
    expect(result!.code).toContain('const handle = 1;');
  });

  it.each([
    ['function declaration', 'export function handleError({ error }) { console.error(error); }', 'handleError'],
    ['arrow function', HANDLE_ERROR, 'handleError'],
    ['local exported by specifier', 'const onError = () => {};\nexport { onError as handleError };', 'onError'],
    ['re-export', "export { handleError } from './errors';", '__SENTRY_REEXPORT_handleError__'],
  ])('wraps `handleError` (%s)', async (_, code, target) => {
    const result = await transform(makePlugin({ serverHooks: true }), PATH, code);
    expect(expectWrappedHandleError(result, PATH)).toBe(target);
  });

  it('adds `handleError` when the module exports none', async () => {
    const result = await transform(makePlugin({ serverHooks: true }), PATH, 'export const handle = makeHandle();');
    expectWrappedHandle(result, PATH);
    expectAddedHook(result, PATH, 'handleError', 'handleErrorWithSentry');
  });

  it('adds both hooks to a module that exports neither', async () => {
    const result = await transform(makePlugin({ serverHooks: true }), PATH, "import './instrument';");
    expectAddedHook(result, PATH, 'handle', '_INTERNAL_autoSentryHandle');
    expectAddedHook(result, PATH, 'handleError', 'handleErrorWithSentry');
  });

  it.each([
    ['alone', 'export const handle = Sentry.sentryHandle();'],
    ['first in a sequence', 'export const handle = sequence(sentryHandle(), myHandle);'],
    ['later in a sequence', 'export const handle = sequence(myHandle, sentryHandle({ handleUnknownRoutes: true }));'],
    ['through another binding', 'const sentry = sentryHandle();\nexport const handle = sequence(sentry, myHandle);'],
    ['with a type assertion', 'export const handle = sequence(sentryHandle()) as Handle;'],
    ['with the Cloudflare handle', 'export const handle = sequence(initCloudflareSentryHandle({}), sentryHandle());'],
  ])('leaves a `handle` that calls `sentryHandle` alone (%s)', async (_, code) => {
    const result = await transform(makePlugin({ serverHooks: true }), PATH, `${code}\n${HANDLE_ERROR}`);
    expectWrappedHandleError(result, PATH);
    expect(result!.code).toContain(code);
    expect(result!.code).not.toContain(SEQUENCE_IMPORT);
    expect(result!.code).not.toContain('_INTERNAL_autoSentryHandle');
  });

  it.each([
    ['inline', 'export const handleError = Sentry.handleErrorWithSentry(() => {});'],
    ['without a handler', 'export const handleError = handleErrorWithSentry();'],
    ['with a type assertion', 'export const handleError = handleErrorWithSentry(onError) satisfies HandleServerError;'],
    ['by specifier', 'const onError = handleErrorWithSentry(log);\nexport { onError as handleError };'],
  ])('leaves a `handleError` that calls `handleErrorWithSentry` alone (%s)', async (_, code) => {
    const result = await transform(makePlugin({ serverHooks: true }), PATH, `export const handle = h;\n${code}`);
    expectWrappedHandle(result, PATH);
    expect(result!.code).toContain(code);
    expect(result!.code).not.toContain('__SENTRY_handleError__');
  });

  it('does not transform a module the user set up by hand', async () => {
    const code = [
      "import * as Sentry from '@sentry/sveltekit';",
      "import { sequence } from '@sveltejs/kit/hooks';",
      'export const handleError = Sentry.handleErrorWithSentry();',
      'export const handle = sequence(Sentry.sentryHandle(), myHandle);',
    ].join('\n');
    expect(await transform(makePlugin({ serverHooks: true }), PATH, code)).toBeNull();
  });

  it('leaves `handle` alone when only the Cloudflare handle is there', async () => {
    const code = `export const handle = sequence(initCloudflareSentryHandle({}), myHandle);\n${HANDLE_ERROR}`;
    const result = await transform(makePlugin({ serverHooks: true }), PATH, code);

    expectWrappedHandleError(result, PATH);
    expect(result!.code).toContain('export const handle = sequence(initCloudflareSentryHandle({}), myHandle);');
    expect(result!.code).not.toContain('_INTERNAL_autoSentryHandle');
  });

  it.each([
    ['/app/src/hooks.server.js', {}],
    ['/app/src/hooks.server.mjs', {}],
    ['/app/src/hooks.server/index.ts', {}],
    ['/app/src/hooks.server.ts?v=123', {}],
    ['/app/src/custom/server-hooks.ts', { files: { hooks: { server: 'src/custom/server-hooks' } } }],
    ['/app/src/custom/server-hooks/index.js', { files: { hooks: { server: 'src/custom/server-hooks' } } }],
  ])('transforms the server hooks file %s', async (path, kitConfig) => {
    const result = await transform(makePlugin({ serverHooks: true }, kitConfig), path, 'export const handle = h;');
    expectWrappedHandle(result, path);
  });

  it.each([
    ['/app/src/hooks.client.ts', {}],
    ['/app/src/hooks.ts', {}],
    ['/app/src/routes/hooks.server.svelte', {}],
    ['/app/src/hooks.server.ts', { files: { hooks: { server: 'src/custom/server-hooks' } } }],
  ])('does not transform %s', async (path, kitConfig) => {
    expect(await transform(makePlugin({ serverHooks: true }, kitConfig), path, 'export const handle = h;')).toBeNull();
  });

  it('does not transform the server hooks file in the client environment', async () => {
    const result = await transform(makePlugin({ serverHooks: true }), PATH, 'export const handle = h;', {
      environment: { name: 'client' },
    });
    expect(result).toBeNull();
  });

  it('transforms the server hooks file when SvelteKit native server tracing is enabled', async () => {
    const plugin = makePlugin({ serverHooks: true }, { tracing: { server: true } });
    // @ts-expect-error this exists and is callable
    await plugin.configResolved({ build: { ssr: true } });
    expectWrappedHandle(
      await transform(plugin, PATH, 'export const handle = h;', { environment: { name: 'ssr' } }),
      PATH,
    );
  });

  it('does not transform a CommonJS module', async () => {
    expect(await transform(makePlugin({ serverHooks: true }), PATH, 'module.exports.handle = h;')).toBeNull();
  });

  it('does not transform the server hooks file when the `serverHooks` option is `false`', async () => {
    const plugin = makePlugin({ serverHooks: false, serverRoute: true });
    expect(await transform(plugin, PATH, 'export const handle = h;')).toBeNull();
  });

  it('has Vite call the hook for every module', () => {
    const plugin = makePlugin({ serverRoute: true, serverHooks: true });
    expect(plugin?.transform).toEqual({ handler: expect.any(Function) });
  });

  describe('in debug mode', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('logs the wrapped hooks', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const plugin = makeAutoInstrumentationPlugin({ debug: true, serverHooks: true, getKitConfig: async () => ({}) });
      await transform(plugin, PATH, 'export const handle = h;');
      expect(logSpy).toHaveBeenCalledWith(`Wrapping handle and handleError in ${PATH} with Sentry`);
    });
  });
});

describe('client hooks rule', () => {
  const PATH = '/app/src/hooks.client.ts';

  it.each([
    ['arrow function', 'export const handleError = ({ error }) => console.error(error);', 'handleError'],
    ['function declaration', 'export function handleError({ error }) {}', 'handleError'],
    ['re-export', "export { handleError } from './errors';", '__SENTRY_REEXPORT_handleError__'],
  ])('wraps `handleError` (%s)', async (_, code, target) => {
    const result = await transform(makePlugin({ clientHooks: true }), PATH, code);
    expect(expectWrappedHandleError(result, PATH)).toBe(target);
    expect(result!.code).not.toContain(SEQUENCE_IMPORT);
    expect(exportedLocal(parseModule(result!.code, PATH) as any, 'handle')).toBeUndefined();
  });

  it('adds `handleError` when the module exports none', async () => {
    const result = await transform(makePlugin({ clientHooks: true }), PATH, 'Sentry.init({});');
    expectAddedHook(result, PATH, 'handleError', 'handleErrorWithSentry');
  });

  it('leaves a `handleError` the user wrapped by hand alone', async () => {
    const code = 'export const handleError = Sentry.handleErrorWithSentry(myErrorHandler);';
    expect(await transform(makePlugin({ clientHooks: true }), PATH, code)).toBeNull();
  });

  it('transforms a custom client hooks file', async () => {
    const path = '/app/src/client-hooks/index.ts';
    const plugin = makePlugin({ clientHooks: true }, { files: { hooks: { client: 'src/client-hooks' } } });
    expectWrappedHandleError(await transform(plugin, path, 'export const handleError = () => {};'), path);
  });

  it.each(['/app/src/hooks.server.ts', '/app/src/routes/+page.ts'])('does not transform %s', async path => {
    expect(await transform(makePlugin({ clientHooks: true }), path, 'export const handleError = () => {};')).toBeNull();
  });

  it('does not transform the client hooks file when the `clientHooks` option is `false`', async () => {
    const plugin = makePlugin({ clientHooks: false, serverHooks: true });
    expect(await transform(plugin, PATH, 'export const handleError = () => {};')).toBeNull();
  });
});
