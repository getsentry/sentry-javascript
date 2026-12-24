import { parseSync, type Plugin } from 'vite';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadParser, parseModule } from '@sentry/bundler-plugins/rewriter';
import {
  makeTransformPlugin,
  wrapGlobalMiddleware,
  wrapRouteMiddleware,
  wrapServerFnMiddleware,
} from '../../src/vite/autoInstrumentMiddleware';

beforeAll(async () => {
  await loadParser();
});

type PluginWithTransform = Plugin & {
  transform: {
    filter: { id: RegExp[] };
    handler: (code: string, id: string) => { code: string; map: unknown } | null;
  };
};

describe('makeTransformPlugin', () => {
  const createStartFile = `
import { createStart } from '@tanstack/react-start';
createStart(() => ({ requestMiddleware: [authMiddleware] }));
`;

  const routeFile = `
import { createFileRoute } from '@tanstack/react-router';
export const Route = createFileRoute('/foo')({
  server: {
    middleware: [authMiddleware],
    handlers: { GET: () => ({}) },
  },
});
`;

  const tsxRouteFile = `import { createFileRoute } from '@tanstack/react-router';
export const Route = createFileRoute('/foo')({
  server: { middleware: [authMiddleware] },
  component: Page,
});
function Page() {
  return <main>hello</main>;
}
function Skipped() {
  return <div />;
}
`;

  it('does not instrument non-TS/JS files', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const result = plugin.transform.handler(createStartFile, '/app/start.css');

    expect(result).toBeNull();
  });

  it('makes no plugin when no rule is on', () => {
    const autoInstrument = { middleware: false, globalMiddleware: false, serverEntry: false };

    expect(makeTransformPlugin({ autoInstrument })).toBeUndefined();
  });

  it.each([
    ['`autoInstrument: false`', { autoInstrument: false }],
    ['`autoInstrument: false` over the deprecated option', { autoInstrument: false, autoInstrumentMiddleware: true }],
  ] as const)('makes no plugin with %s', (_name, options) => {
    expect(makeTransformPlugin(options)).toBeUndefined();
  });

  it.each([
    ['`autoInstrument: { middleware: false }`', { autoInstrument: { middleware: false } }],
    ['the deprecated option', { autoInstrumentMiddleware: false }],
  ] as const)('only turns off the middleware rules with %s', (_name, options) => {
    const plugin = makeTransformPlugin(options) as PluginWithTransform;
    const result = plugin.transform.handler(createStartFile, '/app/start.ts');

    expect(result!.code).not.toContain('wrapMiddlewaresWithSentry');
    expect(result!.code).toContain('sentryGlobalRequestMiddleware');
  });

  it.each([
    ['`autoInstrument: true`', { autoInstrument: true }],
    ['`autoInstrument: { middleware: true }`', { autoInstrument: { middleware: true } }],
    [
      '`autoInstrument` over the deprecated option',
      { autoInstrument: { middleware: true }, autoInstrumentMiddleware: false },
    ],
    ['`autoInstrument: true` over the deprecated option', { autoInstrument: true, autoInstrumentMiddleware: false }],
    ['`autoInstrument: {}` over the deprecated option', { autoInstrument: {}, autoInstrumentMiddleware: false }],
  ] as const)('wraps middleware with %s', (_name, options) => {
    const plugin = makeTransformPlugin(options) as PluginWithTransform;
    const result = plugin.transform.handler(createStartFile, '/app/start.ts');

    expect(result!.code).toContain('wrapMiddlewaresWithSentry');
  });

  it('only annotates components when the middleware rules are off', () => {
    const plugin = makeTransformPlugin({
      autoInstrumentMiddleware: false,
      reactComponentAnnotation: { enabled: true },
    }) as PluginWithTransform;
    const result = plugin.transform.handler(tsxRouteFile, '/app/routes/foo.tsx');

    expect(result!.code).toContain('middleware: [authMiddleware]');
    expect(result!.code).toContain('<main data-sentry-component="Page" data-sentry-source-file="foo.tsx">');
  });

  it('wraps middleware and annotates components in one pass, with one source map', () => {
    const plugin = makeTransformPlugin({
      reactComponentAnnotation: { enabled: true, ignoredComponents: ['Skipped'] },
    }) as PluginWithTransform;
    const parse = vi.fn((input: string, options: object) => parseSync('module', input, options).program);

    const result = plugin.transform.handler.call(
      { meta: { rolldownVersion: '1.2.11' }, parse },
      tsxRouteFile,
      '/app/routes/foo.tsx',
    );

    expect(parse).toHaveBeenCalledTimes(1);
    expect(result!.code).toBe(`import { wrapMiddlewaresWithSentry } from '@sentry/tanstackstart-react';
import { createFileRoute } from '@tanstack/react-router';
export const Route = createFileRoute('/foo')({
  server: { middleware: wrapMiddlewaresWithSentry({ authMiddleware }) },
  component: Page,
});
function Page() {
  return <main data-sentry-component="Page" data-sentry-source-file="foo.tsx">hello</main>;
}
function Skipped() {
  return <div />;
}
`);
    expect(result!.map).toMatchObject({ sources: ['/app/routes/foo.tsx'], names: expect.arrayContaining(['Page']) });
  });

  it('only calls the hook for source files', () => {
    const { filter } = (makeTransformPlugin() as PluginWithTransform).transform;

    expect(filter.id.some(pattern => pattern.test('/app/routes/foo.tsx?tss-serverfn-split'))).toBe(true);
    expect(filter.id.some(pattern => pattern.test('/app/styles.css'))).toBe(false);
  });

  it('does not instrument files without createStart or createFileRoute', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const code = "export const foo = 'bar';";
    const result = plugin.transform.handler(code, '/app/other.ts');

    expect(result).toBeNull();
  });

  it('does not instrument files that already use wrapMiddlewaresWithSentry', () => {
    const plugin = makeTransformPlugin({ autoInstrument: { globalMiddleware: false } }) as PluginWithTransform;
    const code = `
import { createStart } from '@tanstack/react-start';
import { wrapMiddlewaresWithSentry } from '@sentry/tanstackstart-react';
createStart(() => ({ requestMiddleware: wrapMiddlewaresWithSentry({ myMiddleware }) }));
`;
    const result = plugin.transform.handler(code, '/app/start.ts');

    expect(result).toBeNull();
  });

  it('adds import statement when wrapping middlewares', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const result = plugin.transform.handler(createStartFile, '/app/start.ts');

    expect(result).not.toBeNull();
    expect(result!.code).toContain("import { wrapMiddlewaresWithSentry } from '@sentry/tanstackstart-react'");
  });

  it('uses a wrapper the module imports through a re-export', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const code = `
import { createFileRoute } from '@tanstack/react-router';
import { wrapMiddlewaresWithSentry } from '~/lib/sentry';
export const Route = createFileRoute('/a')({ server: { middleware: wrapMiddlewaresWithSentry({ authMiddleware }) } });
export const Other = createFileRoute('/b')({ server: { middleware: [loggingMiddleware] } });
`;
    const result = plugin.transform.handler(code, '/app/routes/a.ts');

    expect(result).not.toBeNull();
    expect(result!.code.match(/import \{ wrapMiddlewaresWithSentry \}/g)).toHaveLength(1);
    expect(result!.code).toContain('middleware: wrapMiddlewaresWithSentry({ loggingMiddleware })');
  });

  it('adds a value import when the module imports the wrapper only as a type', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const code = `
import { createFileRoute } from '@tanstack/react-router';
import type { wrapMiddlewaresWithSentry } from '@sentry/tanstackstart-react';
export const Route = createFileRoute('/a')({ server: { middleware: [authMiddleware] } });
`;
    const result = plugin.transform.handler(code, '/app/routes/a.ts');

    expect(result!.code).toContain("import { wrapMiddlewaresWithSentry } from '@sentry/tanstackstart-react';");
  });

  it('instruments server function middlewares in a module whose id ends in a query', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const code = `
import { createServerFn } from '@tanstack/react-start';
const serverFn = createServerFn().middleware([authMiddleware]).handler(async () => ({}));
`;
    const result = plugin.transform.handler(code, '/app/routes/foo.tsx?tss-serverfn-split');

    expect(result).not.toBeNull();
    expect(result!.code).toContain('.middleware(wrapMiddlewaresWithSentry({ authMiddleware }))');
  });

  it('does not instrument non-TS/JS files whose id ends in a query', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const result = plugin.transform.handler(createStartFile, '/app/start.css?direct');

    expect(result).toBeNull();
  });

  it('instruments both start files and route files', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;

    const startResult = plugin.transform.handler(createStartFile, '/app/start.ts');
    expect(startResult).not.toBeNull();
    expect(startResult!.code).toContain('wrapMiddlewaresWithSentry');

    const routeResult = plugin.transform.handler(routeFile, '/app/routes/foo.ts');
    expect(routeResult).not.toBeNull();
    expect(routeResult!.code).toContain('wrapMiddlewaresWithSentry');
  });

  it('warns about middlewares that cannot be auto-wrapped', () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const plugin = makeTransformPlugin() as PluginWithTransform;
    const code = `
import { createStart } from '@tanstack/react-start';
createStart(() => ({ requestMiddleware: [getMiddleware()] }));
`;
    plugin.transform.handler(code, '/app/start.ts');

    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining('Could not auto-instrument requestMiddleware'));

    consoleWarnSpy.mockRestore();
  });

  it('keeps the warning text for middlewares that cannot be auto-wrapped', () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const plugin = makeTransformPlugin() as PluginWithTransform;
    const code = `
import { createStart } from '@tanstack/react-start';
createStart(() => ({ requestMiddleware: [getMiddleware()], functionMiddleware: [...shared] }));
`;
    plugin.transform.handler(code, '/app/start.ts');

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      '[Sentry] Could not auto-instrument requestMiddleware and functionMiddleware in /app/start.ts. ' +
        'To instrument these middlewares, use wrapMiddlewaresWithSentry() manually. ',
    );

    consoleWarnSpy.mockRestore();
  });

  it('returns a source map for the rewritten code', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const result = plugin.transform.handler(createStartFile, '/app/start.ts');

    expect(result!.map).toEqual(expect.objectContaining({ mappings: expect.any(String) }));
    expect(() => parseModule(result!.code, '/app/start.ts')).not.toThrow();
  });

  it('instruments a createStart file whose id does not contain "start"', () => {
    const plugin = makeTransformPlugin({ autoInstrument: { globalMiddleware: false } }) as PluginWithTransform;
    const result = plugin.transform.handler(createStartFile, '/app/src/app-entry.ts');

    expect(result!.code).toContain('requestMiddleware: wrapMiddlewaresWithSentry({ authMiddleware })');
  });

  it('wraps the other sites of a file in which one site is already wrapped', () => {
    const plugin = makeTransformPlugin({ autoInstrument: { globalMiddleware: false } }) as PluginWithTransform;
    const code = `
import { createStart } from '@tanstack/react-start';
import { wrapMiddlewaresWithSentry } from '@sentry/tanstackstart-react';
createStart(() => ({
  requestMiddleware: wrapMiddlewaresWithSentry({ myMiddleware }),
  functionMiddleware: [loggingMiddleware],
}));
`;
    const result = plugin.transform.handler(code, '/app/start.ts');

    expect(result!.code).toContain('requestMiddleware: wrapMiddlewaresWithSentry({ myMiddleware })');
    expect(result!.code).toContain('functionMiddleware: wrapMiddlewaresWithSentry({ loggingMiddleware })');
    expect(result!.code.match(/import \{ wrapMiddlewaresWithSentry \}/g)).toHaveLength(1);
  });

  it("inserts the import after a 'use server' directive", () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const result = plugin.transform.handler(`'use server';\n${createStartFile}`, '/app/start.ts');

    expect(result!.code).toMatch(
      /^'use server';\nimport \{ wrapMiddlewaresWithSentry \} from '@sentry\/tanstackstart-react';/,
    );
  });

  it("parses with Rolldown's `this.parse` in Vite 8", () => {
    const plugin = makeTransformPlugin({ autoInstrument: { globalMiddleware: false } }) as PluginWithTransform;
    const parse = vi.fn((input: string, options: object) => parseSync('module', input, options).program);
    const code = `${createStartFile}const typed: string = '';\n`;

    const result = plugin.transform.handler.call({ meta: { rolldownVersion: '1.2.11' }, parse }, code, '/app/start.ts');
    expect(parse).toHaveBeenCalledWith(code, { lang: 'ts', preserveParens: false });
    expect(result!.code).toContain('requestMiddleware: wrapMiddlewaresWithSentry({ authMiddleware })');
  });

  it('instruments server function middlewares', () => {
    const plugin = makeTransformPlugin() as PluginWithTransform;
    const code = `
import { createServerFn } from '@tanstack/react-start';
export const serverFn = createServerFn().middleware([authMiddleware]).handler(async () => ({}));
`;
    const result = plugin.transform.handler(code, '/app/routes/foo.ts');

    expect(result!.code).toContain('.middleware(wrapMiddlewaresWithSentry({ authMiddleware }))');
    expect(result!.code).toContain("import { wrapMiddlewaresWithSentry } from '@sentry/tanstackstart-react'");
  });
});

describe('global middleware rule', () => {
  const IMPORT =
    "import { sentryGlobalRequestMiddleware, sentryGlobalFunctionMiddleware } from '@sentry/tanstackstart-react';";
  const START_IMPORT = "import { createStart } from '@tanstack/react-start';";

  function transform(code: string, environment = 'ssr', options: Parameters<typeof makeTransformPlugin>[0] = {}) {
    const plugin = makeTransformPlugin({ ...options }) as PluginWithTransform;
    return plugin.transform.handler.call({ environment: { name: environment } }, code, '/app/src/start.ts');
  }

  function transformStart(call: string): string | undefined {
    return transform(`${START_IMPORT}\n${call}`)?.code.replace(`${IMPORT}\n${START_IMPORT}\n`, '');
  }

  it('registers the middlewares first and wraps the arrays of the app', () => {
    const code = `${START_IMPORT}
export const startInstance = createStart(() => ({
  requestMiddleware: [csrfMiddleware, authMiddleware],
  functionMiddleware: [getMiddleware()],
}));
`;
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(transform(code)!.code).toBe(`import { wrapMiddlewaresWithSentry } from '@sentry/tanstackstart-react';
${IMPORT}
${START_IMPORT}
export const startInstance = createStart(() => ({
  requestMiddleware: [sentryGlobalRequestMiddleware, ...wrapMiddlewaresWithSentry({ csrfMiddleware, authMiddleware })],
  functionMiddleware: [sentryGlobalFunctionMiddleware, ...[getMiddleware()]],
}));
`);
    consoleWarnSpy.mockRestore();
  });

  const BOTH =
    'requestMiddleware: [sentryGlobalRequestMiddleware], functionMiddleware: [sentryGlobalFunctionMiddleware],';

  it.each([
    ['an empty object', 'createStart(() => ({}));', `createStart(() => ({ ${BOTH}}));`],
    [
      'an async function with a block',
      'createStart(async () => { const x = await y(); return { defaultSsr: x }; });',
      `createStart(async () => { const x = await y(); return { ${BOTH} defaultSsr: x }; });`,
    ],
    [
      'a function expression',
      'createStart(function () { return {}; });',
      `createStart(function () { return { ${BOTH}}; });`,
    ],
    [
      'each returned object, but not one of an inner function',
      'createStart(() => { const f = () => { return {}; }; if (a) return {}; return {}; });',
      `createStart(() => { const f = () => { return {}; }; if (a) return { ${BOTH}}; return { ${BOTH}}; });`,
    ],
    [
      'shorthand properties',
      'createStart(() => ({ requestMiddleware, functionMiddleware }));',
      'createStart(() => ({ requestMiddleware: [sentryGlobalRequestMiddleware, ...(requestMiddleware ?? [])], functionMiddleware: [sentryGlobalFunctionMiddleware, ...(functionMiddleware ?? [])] }));',
    ],
    [
      'values that are not arrays',
      'createStart(() => ({ requestMiddleware: a || b, functionMiddleware: undefined }));',
      'createStart(() => ({ requestMiddleware: [sentryGlobalRequestMiddleware, ...((a || b) ?? [])], functionMiddleware: [sentryGlobalFunctionMiddleware, ...((undefined) ?? [])] }));',
    ],
  ])('registers the middlewares in %s', (_name, call, expected) => {
    expect(transformStart(call)).toBe(expected);
    expect(() => parseModule(expected, '/app/src/start.ts')).not.toThrow();
  });

  it.each([
    ['aliased', "import { createStart as start } from '@tanstack/react-start';\nstart(() => ({}));"],
    ['namespace', "import * as Start from '@tanstack/react-start';\nStart.createStart(() => ({}));"],
  ])('finds an %s import of `createStart`', (_name, code) => {
    expect(transform(code)!.code).toContain(BOTH);
  });

  it('only registers a middleware whose key a spread cannot hold', () => {
    const result = transform(`${START_IMPORT}\ncreateStart(() => ({ ...base, requestMiddleware: [] }));`);

    expect(result!.code).toBe(
      `import { sentryGlobalRequestMiddleware } from '@sentry/tanstackstart-react';\n${START_IMPORT}\ncreateStart(() => ({ ...base, requestMiddleware: [sentryGlobalRequestMiddleware, ...[]] }));`,
    );
  });

  it.each([
    [
      'named',
      "import { sentryGlobalRequestMiddleware } from '@sentry/tanstackstart-react';",
      'sentryGlobalRequestMiddleware',
    ],
    ['aliased', "import { sentryGlobalRequestMiddleware as first } from '@sentry/tanstackstart-react';", 'first'],
    ['namespace', "import * as Sentry from '@sentry/tanstackstart-react';", 'Sentry.sentryGlobalRequestMiddleware'],
  ])('leaves a module alone that registers a middleware by hand (%s import)', (_name, sentryImport, name) => {
    const code = `${sentryImport}\n${START_IMPORT}\ncreateStart(() => ({ requestMiddleware: [${name}] }));`;

    expect(transform(code, 'ssr', { autoInstrument: { middleware: false } })).toBeNull();
  });

  it.each([
    ['the client environment', 'client', {}],
    ['`globalMiddleware: false`', 'ssr', { autoInstrument: { globalMiddleware: false } }],
  ])('does nothing in %s', (_name, environment, options) => {
    expect(transform(`${START_IMPORT}\ncreateStart(() => ({}));`, environment, options)).toBeNull();
  });

  it.each([
    ['an options object that is not a literal', `${START_IMPORT}\ncreateStart(() => options);`],
    ['a factory from elsewhere', `${START_IMPORT}\ncreateStart(getOptions);`],
    ['a getter', `${START_IMPORT}\ncreateStart(() => ({ ...a, get requestMiddleware() { return []; } }));`],
    ['a `createStart` of another package', "import { createStart } from './start';\ncreateStart(() => ({}));"],
    ['CommonJS', "const { createStart } = require('@tanstack/react-start');\ncreateStart(() => ({}));"],
  ])('leaves %s alone', (_name, code) => {
    expect(transform(code)).toBeNull();
  });
});

describe('wrapGlobalMiddleware', () => {
  it('wraps requestMiddleware and functionMiddleware arrays', () => {
    const code = `
createStart(() => ({
  requestMiddleware: [authMiddleware],
  functionMiddleware: [loggingMiddleware],
}));
`;
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('requestMiddleware: wrapMiddlewaresWithSentry({ authMiddleware })');
    expect(result.code).toContain('functionMiddleware: wrapMiddlewaresWithSentry({ loggingMiddleware })');
    expect(result.skipped).toHaveLength(0);
  });

  it.each([
    ['as const', '[authMiddleware] as const'],
    ['satisfies', '[authMiddleware] satisfies Middleware[]'],
    ['angle bracket assertion', '<Middleware[]>[authMiddleware]'],
    ['non-null assertion', '[authMiddleware]!'],
    ['parentheses', '([authMiddleware])'],
  ])('wraps an array inside a type-only wrapper (%s)', (_, value) => {
    const code = `createStart(() => ({ requestMiddleware: ${value} }));`;
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('wrapMiddlewaresWithSentry({ authMiddleware })');
    expect(result.code).not.toContain('[authMiddleware]');
  });

  it('wraps single middleware entry correctly', () => {
    const code = 'createStart(() => ({ requestMiddleware: [singleMiddleware] }));';
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('requestMiddleware: wrapMiddlewaresWithSentry({ singleMiddleware })');
  });

  it('wraps multiple middleware entries correctly', () => {
    const code = 'createStart(() => ({ requestMiddleware: [a, b, c] }));';
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('requestMiddleware: wrapMiddlewaresWithSentry({ a, b, c })');
  });

  it('does not wrap empty middleware arrays', () => {
    const code = 'createStart(() => ({ requestMiddleware: [] }));';
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(false);
    expect(result.skipped).toHaveLength(0);
  });

  it('does not wrap if middleware contains function calls', () => {
    const code = 'createStart(() => ({ requestMiddleware: [getMiddleware()] }));';
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(false);
    expect(result.skipped).toContain('requestMiddleware');
  });

  it('wraps valid array and skips invalid array in same file', () => {
    const code = `
createStart(() => ({
  requestMiddleware: [authMiddleware],
  functionMiddleware: [getMiddleware()]
}));
`;
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('requestMiddleware: wrapMiddlewaresWithSentry({ authMiddleware })');
    expect(result.code).toContain('functionMiddleware: [getMiddleware()]');
    expect(result.skipped).toContain('functionMiddleware');
  });

  it('handles trailing commas in middleware arrays', () => {
    const code = 'createStart(() => ({ requestMiddleware: [authMiddleware,] }));';
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('requestMiddleware: wrapMiddlewaresWithSentry({ authMiddleware })');
  });

  it('skips a nested middleware array', () => {
    const code = 'createStart(() => ({ requestMiddleware: [authMiddleware, [loggingMiddleware]] }));';
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(false);
    expect(result.code).toBe(code);
    expect(result.skipped).toEqual(['requestMiddleware']);
  });

  it('is not confused by a `]` inside a string', () => {
    const code = "createStart(() => ({ requestMiddleware: [authMiddleware], name: ']' }));";
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toBe(
      "createStart(() => ({ requestMiddleware: wrapMiddlewaresWithSentry({ authMiddleware }), name: ']' }));",
    );
  });

  it('deduplicates middleware entries', () => {
    const code = 'createStart(() => ({ requestMiddleware: [a, b, a] }));';
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.code).toContain('requestMiddleware: wrapMiddlewaresWithSentry({ a, b })');
  });

  it('ignores middleware keys outside createStart()', () => {
    const code = 'const config = { requestMiddleware: [authMiddleware] };';
    const result = wrapGlobalMiddleware(code, '/app/start.ts', false);

    expect(result.didWrap).toBe(false);
    expect(result.code).toBe(code);
  });

  it('logs debug message when debug is enabled', () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const code = 'createStart(() => ({ requestMiddleware: [authMiddleware] }));';
    wrapGlobalMiddleware(code, '/app/start.ts', true);

    expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('Auto-wrapping requestMiddleware'));

    consoleLogSpy.mockRestore();
  });
});

describe('wrapRouteMiddleware', () => {
  it('wraps route-level middleware arrays', () => {
    const code = `
export const Route = createFileRoute('/foo')({
  server: {
    middleware: [loggingMiddleware],
    handlers: { GET: () => ({}) },
  },
});
`;
    const result = wrapRouteMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('middleware: wrapMiddlewaresWithSentry({ loggingMiddleware })');
    expect(result.skipped).toHaveLength(0);
  });

  it('wraps multiple middlewares in route file', () => {
    const code = `
export const Route = createFileRoute('/foo')({
  server: {
    middleware: [authMiddleware, loggingMiddleware],
    handlers: { GET: () => ({}) },
  },
});
`;
    const result = wrapRouteMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('middleware: wrapMiddlewaresWithSentry({ authMiddleware, loggingMiddleware })');
  });

  it('wraps handler-level middleware arrays', () => {
    const code = `
export const Route = createFileRoute('/foo')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [loggingMiddleware],
          handler: () => ({ data: 'test' }),
        },
      }),
  },
});
`;
    const result = wrapRouteMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('middleware: wrapMiddlewaresWithSentry({ loggingMiddleware })');
  });

  it('wraps multiple handler-level middleware arrays in same file', () => {
    const code = `
export const Route = createFileRoute('/foo')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [readMiddleware],
          handler: () => ({}),
        },
        POST: {
          middleware: [writeMiddleware, authMiddleware],
          handler: () => ({}),
        },
      }),
  },
});
`;
    const result = wrapRouteMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('middleware: wrapMiddlewaresWithSentry({ readMiddleware })');
    expect(result.code).toContain('middleware: wrapMiddlewaresWithSentry({ writeMiddleware, authMiddleware })');
  });

  it('does not wrap empty middleware arrays', () => {
    const code = `
export const Route = createFileRoute('/foo')({
  server: {
    middleware: [],
    handlers: { GET: () => ({}) },
  },
});
`;
    const result = wrapRouteMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(false);
    expect(result.skipped).toHaveLength(0);
  });

  it('does not wrap middleware containing function calls', () => {
    const code = `
export const Route = createFileRoute('/foo')({
  server: {
    middleware: [createMiddleware()],
    handlers: { GET: () => ({}) },
  },
});
`;
    const result = wrapRouteMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(false);
    expect(result.skipped).toContain('middleware');
  });

  it('wraps both route-level and handler-level middleware in same file', () => {
    const code = `
export const Route = createFileRoute('/foo')({
  server: {
    middleware: [routeMiddleware],
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [getMiddleware],
          handler: () => ({}),
        },
      }),
  },
});
`;
    const result = wrapRouteMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('middleware: wrapMiddlewaresWithSentry({ routeMiddleware })');
    expect(result.code).toContain('middleware: wrapMiddlewaresWithSentry({ getMiddleware })');
  });

  it('logs debug message when debug is enabled', () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const code = `
export const Route = createFileRoute('/foo')({
  server: {
    middleware: [authMiddleware],
    handlers: { GET: () => ({}) },
  },
});
`;
    wrapRouteMiddleware(code, '/app/routes/foo.ts', true);

    expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('Auto-wrapping middleware'));

    consoleLogSpy.mockRestore();
  });
});

describe('wrapServerFnMiddleware', () => {
  it('wraps single middleware in createServerFn().middleware()', () => {
    const code = `
const serverFn = createServerFn()
  .middleware([authMiddleware])
  .handler(async () => ({}));
`;
    const result = wrapServerFnMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('.middleware(wrapMiddlewaresWithSentry({ authMiddleware }))');
    expect(result.skipped).toHaveLength(0);
  });

  it('wraps multiple middlewares in createServerFn().middleware()', () => {
    const code = `
const serverFn = createServerFn()
  .middleware([authMiddleware, loggingMiddleware])
  .handler(async () => ({}));
`;
    const result = wrapServerFnMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('.middleware(wrapMiddlewaresWithSentry({ authMiddleware, loggingMiddleware }))');
  });

  it('does not wrap empty middleware arrays', () => {
    const code = `
const serverFn = createServerFn()
  .middleware([])
  .handler(async () => ({}));
`;
    const result = wrapServerFnMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(false);
    expect(result.skipped).toHaveLength(0);
  });

  it('does not wrap middleware containing function calls', () => {
    const code = `
const serverFn = createServerFn()
  .middleware([createMiddleware()])
  .handler(async () => ({}));
`;
    const result = wrapServerFnMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(false);
    expect(result.skipped).toContain('.middleware(');
  });

  it('handles multiple server functions in same file', () => {
    const code = `
const serverFn1 = createServerFn()
  .middleware([authMiddleware])
  .handler(async () => ({}));

const serverFn2 = createServerFn()
  .middleware([loggingMiddleware])
  .handler(async () => ({}));
`;
    const result = wrapServerFnMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('.middleware(wrapMiddlewaresWithSentry({ authMiddleware }))');
    expect(result.code).toContain('.middleware(wrapMiddlewaresWithSentry({ loggingMiddleware }))');
  });

  it('handles trailing commas in middleware arrays', () => {
    const code = `
const serverFn = createServerFn()
  .middleware([authMiddleware,])
  .handler(async () => ({}));
`;
    const result = wrapServerFnMiddleware(code, '/app/routes/foo.ts', false);

    expect(result.didWrap).toBe(true);
    expect(result.code).toContain('.middleware(wrapMiddlewaresWithSentry({ authMiddleware }))');
  });
});
