import { loadParser, parseModule } from '@sentry/bundler-plugins/rewriter';
import type { Plugin } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeTransformPlugin } from '../../src/vite/autoInstrumentMiddleware';

type PluginWithTransform = Plugin & {
  transform: { handler: (code: string, id: string) => { code: string } | null };
};

const ENTRY_ID = '/app/src/server.ts?sentry-tunnel-original';
const SENTRY_IMPORT = "import { wrapFetchWithSentry } from '@sentry/tanstackstart-react';\n";
const ASSIGN_WRAPPED = '\n__SENTRY_DEFAULT_EXPORT__ = wrapFetchWithSentry(__SENTRY_DEFAULT_EXPORT__);';

function transform(
  code: string,
  { id = ENTRY_ID, environment = 'ssr', autoInstrument = {} }: Record<string, unknown> = {},
): string | undefined {
  const plugin = makeTransformPlugin({
    autoInstrument: { middleware: false, globalMiddleware: false, ...(autoInstrument as object) },
  }) as PluginWithTransform | undefined;
  return plugin?.transform.handler.call({ environment: { name: environment } }, code, id as string)?.code;
}

describe('server entry rule', () => {
  beforeAll(async () => {
    await loadParser();
  });

  it.each([
    [
      'an object',
      'export default { fetch: handle };',
      `var __SENTRY_DEFAULT_EXPORT__ = { fetch: handle };\nexport { __SENTRY_DEFAULT_EXPORT__ as default };${ASSIGN_WRAPPED}`,
    ],
    [
      'a call',
      'export default createServerEntry({ fetch: handle });',
      `var __SENTRY_DEFAULT_EXPORT__ = createServerEntry({ fetch: handle });\nexport { __SENTRY_DEFAULT_EXPORT__ as default };${ASSIGN_WRAPPED}`,
    ],
    [
      'a named function',
      'export default function handle() {}',
      'function handle() {}\nvar __SENTRY_DEFAULT_EXPORT__ = handle;\nexport { __SENTRY_DEFAULT_EXPORT__ as default };\n__SENTRY_DEFAULT_EXPORT__ = wrapFetchWithSentry(handle);',
    ],
    [
      'a specifier',
      'const entry = { fetch: handle };\nexport { entry as default, other };',
      'const entry = { fetch: handle };\nvar __SENTRY_DEFAULT_EXPORT__ = entry;\nexport { __SENTRY_DEFAULT_EXPORT__ as default };\nexport { other };\n__SENTRY_DEFAULT_EXPORT__ = wrapFetchWithSentry(entry);',
    ],
    [
      'a re-export of a default export',
      "export { default } from './entry';",
      "import __SENTRY_REEXPORT_default__ from './entry';\nvar __SENTRY_DEFAULT_EXPORT__ = wrapFetchWithSentry(__SENTRY_REEXPORT_default__);\nexport { __SENTRY_DEFAULT_EXPORT__ as default };",
    ],
    [
      'a re-export of a named export',
      "export { entry as default } from './entry';",
      "import { entry as __SENTRY_REEXPORT_default__ } from './entry';\nvar __SENTRY_DEFAULT_EXPORT__ = wrapFetchWithSentry(__SENTRY_REEXPORT_default__);\nexport { __SENTRY_DEFAULT_EXPORT__ as default };",
    ],
  ])('wraps %s', (_name, code, expected) => {
    expect(transform(code)).toBe(`${SENTRY_IMPORT}${expected}`);
    expect(() => parseModule(expected, '/app/src/server.ts')).not.toThrow();
  });

  it.each([
    [
      'named',
      "import { wrapFetchWithSentry } from '@sentry/tanstackstart-react';\nexport default wrapFetchWithSentry(entry);",
    ],
    [
      'aliased',
      "import { wrapFetchWithSentry as wrap } from '@sentry/tanstackstart-react';\nconst handler = wrap(entry);\nexport default createServerEntry(handler);",
    ],
    [
      'namespace',
      "import * as Sentry from '@sentry/tanstackstart-react';\nconst handler = Sentry.wrapFetchWithSentry(entry);\nexport { handler as default };",
    ],
  ])('leaves an entry alone that uses the wrapper by hand (%s import)', (_name, code) => {
    expect(transform(code)).toBeUndefined();
  });

  it.each([
    ['CommonJS', 'module.exports = { fetch: handle };'],
    ['no default export', "export * from './entry';\nexport const fetch = handle;"],
    ['a namespace as the default export', "export * as default from './entry';"],
  ])('leaves a module with %s alone', (_name, code) => {
    expect(transform(code)).toBeUndefined();
  });

  it.each([
    ['another module', { id: '/app/src/server.ts' }],
    ['a module of a package', { id: '/app/node_modules/pkg/server.ts?sentry-tunnel-original' }],
    ['the client environment', { environment: 'client' }],
    ['`serverEntry: false`', { autoInstrument: { serverEntry: false } }],
  ])('does nothing in %s', (_name, options) => {
    expect(transform('export default { fetch: handle };', options)).toBeUndefined();
  });
});
