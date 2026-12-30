import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadParser, parseModule } from '@sentry/bundler-plugins/rewriter';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sentryCloudflareAutoInstrumentPlugin } from '../../src/vite/autoInstrument';

const { idResolver } = vi.hoisted(() => ({ idResolver: vi.fn() }));
vi.mock('vite', () => ({ createIdResolver: () => idResolver }));

const { loadAndParseConfig } = vi.hoisted(() => ({ loadAndParseConfig: vi.fn() }));
vi.mock('@cloudflare/config', () => ({ loadAndParseConfig }));

function parseJS(code: string) {
  return parseModule(code, 'module.js') as unknown as { body: any[] };
}

function callTransform(
  plugin: ReturnType<typeof sentryCloudflareAutoInstrumentPlugin>,
  context: object,
  code: string,
  id: string,
): any {
  const { handler } = plugin.transform as { handler: (this: object, code: string, id: string) => unknown };
  return handler.call(context, code, id);
}

beforeAll(async () => {
  await loadParser();
  await import('wrangler');
});

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function writeTempDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'sentry-cf-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

// ---------------------------------------------------------------------------
// Plugin integration (transform hook with mock this.parse)
// ---------------------------------------------------------------------------

describe('sentryCloudflareAutoInstrumentPlugin', () => {
  async function createPlugin(wranglerToml: string) {
    const dir = writeTempDir({ 'wrangler.toml': wranglerToml });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const mainMatch = wranglerToml.match(/main\s*=\s*"([^"]+)"/);
    const entryPath = join(dir, mainMatch?.[1] ?? 'src/index.ts');

    // Bind a mock `this.parse` that delegates to oxc.
    const boundTransform = (code: string, id: string) =>
      callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, id);

    return { transform: boundTransform, entryPath, plugin };
  }

  it('runs after the other plugins, under its own name', () => {
    expect(sentryCloudflareAutoInstrumentPlugin()).toMatchObject({
      name: 'sentry-cloudflare-auto-instrument',
      enforce: 'post',
      transform: { handler: expect.any(Function) },
    });
  });

  it('only parses the entry', async () => {
    const { plugin, entryPath } = await createPlugin('main = "src/index.ts"');
    const parse = vi.fn((code: string) => parseJS(code));
    const context = { meta: { rolldownVersion: '1.0.0' }, parse };
    const code = 'export default { fetch() { return new Response("ok"); } };';

    await callTransform(plugin, context, code, '/some/other/file.ts');
    expect(parse).not.toHaveBeenCalled();

    await callTransform(plugin, context, code, entryPath);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('transforms the entry file', async () => {
    const { transform: tx, entryPath } = await createPlugin('main = "src/index.ts"');

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await tx(code, entryPath);
    expect(result).toBeDefined();
    expect(result.code).toContain('__SENTRY__.withSentry(');
  });

  it('wraps the entry with `@sentry/nextjs/cloudflare` in a vinext build', async () => {
    const dir = writeTempDir({ 'wrangler.toml': 'main = "src/index.ts"' });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, plugins: [{ name: 'vinext:config' }] });
    const resolve = vi
      .fn()
      .mockResolvedValue({ id: join(dir, 'node_modules/@sentry/nextjs/build/esm/cloudflare/index.js') });

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c), resolve },
      code,
      join(dir, 'src/index.ts'),
    );

    expect(resolve).toHaveBeenCalledWith('@sentry/nextjs/cloudflare', join(dir, 'src/index.ts'));
    expect(result.code).toBe(
      "import * as __SENTRY__ from '@sentry/nextjs/cloudflare';\n" +
        'var __SENTRY_DEFAULT_EXPORT__ = { fetch() { return new Response("ok"); } };\n' +
        'export { __SENTRY_DEFAULT_EXPORT__ as default };\n' +
        '__SENTRY_DEFAULT_EXPORT__ = __SENTRY__.withSentry(() => undefined, __SENTRY_DEFAULT_EXPORT__);',
    );
  });

  it('wraps the entry with `@sentry/cloudflare` when `@sentry/nextjs/cloudflare` resolves outside a vinext build', async () => {
    const dir = writeTempDir({ 'wrangler.toml': 'main = "src/index.ts"' });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, plugins: [{ name: 'vite:react' }] });
    const resolve = vi
      .fn()
      .mockResolvedValue({ id: join(dir, 'node_modules/@sentry/nextjs/build/esm/cloudflare/index.js') });

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c), resolve },
      code,
      join(dir, 'src/index.ts'),
    );

    expect(result.code).toBe(
      "import * as __SENTRY__ from '@sentry/cloudflare';\n" +
        'var __SENTRY_DEFAULT_EXPORT__ = { fetch() { return new Response("ok"); } };\n' +
        'export { __SENTRY_DEFAULT_EXPORT__ as default };\n' +
        '__SENTRY_DEFAULT_EXPORT__ = __SENTRY__.withSentry(() => undefined, __SENTRY_DEFAULT_EXPORT__);',
    );
  });

  it('wraps the entry with `@sentry/cloudflare` in a vinext build without `@sentry/nextjs`', async () => {
    const dir = writeTempDir({ 'wrangler.toml': 'main = "src/index.ts"' });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, plugins: [{ name: 'vinext:config' }] });
    const resolve = vi.fn().mockResolvedValue(null);

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c), resolve },
      code,
      join(dir, 'src/index.ts'),
    );

    expect(result.code).toBe(
      "import * as __SENTRY__ from '@sentry/cloudflare';\n" +
        'var __SENTRY_DEFAULT_EXPORT__ = { fetch() { return new Response("ok"); } };\n' +
        'export { __SENTRY_DEFAULT_EXPORT__ as default };\n' +
        '__SENTRY_DEFAULT_EXPORT__ = __SENTRY__.withSentry(() => undefined, __SENTRY_DEFAULT_EXPORT__);',
    );
  });

  it('wraps the entry with `@sentry/cloudflare` in a vinext build with an `@sentry/nextjs` without the `./cloudflare` entry', async () => {
    const dir = writeTempDir({ 'wrangler.toml': 'main = "src/index.ts"' });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, plugins: [{ name: 'vinext:config' }] });
    const resolve = vi
      .fn()
      .mockRejectedValue(
        new Error('"./cloudflare" is not exported under the conditions ["workerd"] from package @sentry/nextjs'),
      );

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c), resolve },
      code,
      join(dir, 'src/index.ts'),
    );

    expect(result.code).toBe(
      "import * as __SENTRY__ from '@sentry/cloudflare';\n" +
        'var __SENTRY_DEFAULT_EXPORT__ = { fetch() { return new Response("ok"); } };\n' +
        'export { __SENTRY_DEFAULT_EXPORT__ as default };\n' +
        '__SENTRY_DEFAULT_EXPORT__ = __SENTRY__.withSentry(() => undefined, __SENTRY_DEFAULT_EXPORT__);',
    );
  });

  it('leaves an already-manually-wrapped entry untouched', async () => {
    const { transform: tx, entryPath } = await createPlugin('main = "src/index.ts"');

    const code = [
      "import { withSentry } from '@sentry/cloudflare';",
      'export default withSentry((env) => ({}), { fetch() {} });',
    ].join('\n');
    // No DO classes configured and nothing to wrap → no transform result.
    expect(await tx(code, entryPath)).toBeNull();
  });

  it('skips non-entry files', async () => {
    const { transform: tx } = await createPlugin('main = "src/index.ts"');

    const code = 'export default { fetch() { return new Response("ok"); } };';
    expect(await tx(code, '/some/other/file.ts')).toBeNull();
  });

  it('tolerates query params in module IDs', async () => {
    const { transform: tx, entryPath } = await createPlugin('main = "src/index.ts"');

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = tx(code, `${entryPath}?worker_file`);
    expect(result).toBeDefined();
  });

  it('tolerates JS-flavored extension mismatches', async () => {
    const { transform: tx, entryPath } = await createPlugin('main = "src/index.ts"');
    const jsPath = entryPath.replace(/\.ts$/, '.js');

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = tx(code, jsPath);
    expect(result).toBeDefined();
  });

  it('does not match a non-JS sibling sharing the entry basename', async () => {
    const { transform: tx, entryPath } = await createPlugin('main = "src/index.ts"');
    const cssPath = entryPath.replace(/\.ts$/, '.css');

    const code = 'export default { fetch() { return new Response("ok"); } };';
    expect(await tx(code, cssPath)).toBeNull();
  });

  it('matches Windows-style module IDs against the entry path', async () => {
    const { transform: tx, entryPath } = await createPlugin('main = "src/index.ts"');
    const windowsId = entryPath.replace(/\//g, '\\');

    const code = 'export default { fetch() { return new Response("ok"); } };';
    expect(await tx(code, windowsId)).toBeDefined();
  });

  it('skips modules served to the client environment', async () => {
    const { entryPath, plugin } = await createPlugin('main = "src/index.ts"');

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c), environment: { name: 'client' } },
      code,
      entryPath,
    );
    expect(result).toBeNull();
  });

  it('wraps a configured workflow class in the entry', async () => {
    const dir = writeTempDir({
      'wrangler.toml': [
        'main = "index.ts"',
        '',
        '[[workflows]]',
        'name = "my-workflow"',
        'binding = "MY_WF"',
        'class_name = "MyWorkflow"',
      ].join('\n'),
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const code = ['class WorkflowEntrypoint {}', 'export class MyWorkflow extends WorkflowEntrypoint {}'].join('\n');
    const result = await callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'index.ts'));

    expect(result).toBeDefined();
    expect(result.code).toContain('__SENTRY__.instrumentWorkflowWithSentry(');
  });

  it('wraps a directly-exported WorkerEntrypoint class (structural, no config)', async () => {
    const { transform: tx, entryPath } = await createPlugin('main = "index.ts"');

    const code = [
      "import { WorkerEntrypoint } from 'cloudflare:workers';",
      'export class AdminEntry extends WorkerEntrypoint {',
      '  fetch() { return new Response("admin"); }',
      '}',
    ].join('\n');
    const result = await tx(code, entryPath);

    expect(result).toBeDefined();
    expect(result.code).toBe(
      [
        "import * as __SENTRY__ from '@sentry/cloudflare';",
        "import { WorkerEntrypoint } from 'cloudflare:workers';",
        'export { __SENTRY_WRAPPED_AdminEntry__ as AdminEntry };',
        'class AdminEntry extends WorkerEntrypoint {',
        '  fetch() { return new Response("admin"); }',
        '}',
        'const __SENTRY_WRAPPED_AdminEntry__ = __SENTRY__.withSentry(() => undefined, AdminEntry);',
        '',
      ].join('\n'),
    );
  });

  it('does not wrap a Durable Object class that the config does not list', async () => {
    const { transform: tx, entryPath } = await createPlugin(
      ['main = "index.ts"', '', '[[durable_objects.bindings]]', 'name = "COUNTER"', 'class_name = "Counter"'].join(
        '\n',
      ),
    );

    const code = [
      "import { DurableObject } from 'cloudflare:workers';",
      'export class Counter extends DurableObject {}',
      'export class Archive extends DurableObject {}',
    ].join('\n');
    const result = await tx(code, entryPath);

    expect(result.code).toBe(
      [
        "import * as __SENTRY__ from '@sentry/cloudflare';",
        'const __SENTRY_OPTIONS__ = (env) => { const opts = (() => undefined)(env); return { ...opts, rpcTracePropagationBindings: ["COUNTER", ...(opts?.rpcTracePropagationBindings ?? [])], _rpcTracePropagationExports: ["Counter"] }; };',
        "import { DurableObject } from 'cloudflare:workers';",
        'export { __SENTRY_WRAPPED_Counter__ as Counter };',
        'class Counter extends DurableObject {}',
        'const __SENTRY_WRAPPED_Counter__ = __SENTRY__.instrumentDurableObjectWithSentry(__SENTRY_OPTIONS__, Counter);',
        '',
        'export class Archive extends DurableObject {}',
      ].join('\n'),
    );
  });

  it('wraps a self-bound WorkerEntrypoint whose base class lives in another module (config fallback)', async () => {
    const dir = writeTempDir({
      'wrangler.json': JSON.stringify({
        name: 'worker-self',
        main: 'index.ts',
        services: [{ binding: 'SELF', service: 'worker-self', entrypoint: 'AdminEntry' }],
      }),
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    // Base class is imported, so structural detection can't see it — the config
    // self-binding supplies the name instead.
    const code = ["import { BaseEntry } from './base';", 'export class AdminEntry extends BaseEntry {}'].join('\n');
    const result = await callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'index.ts'));

    expect(result).toBeDefined();
    expect(result.code).toContain('const __SENTRY_WRAPPED_AdminEntry__ = __SENTRY__.withSentry(');
  });

  it('wraps a WorkerEntrypoint named via a services[].entrypoint self-binding (jsonc config)', async () => {
    // Mirrors the `worker-workerentrypoint-rpc` integration test, which declares
    // its entrypoints through `services[].entrypoint` in a wrangler.jsonc.
    const dir = writeTempDir({
      'wrangler.jsonc': [
        '{',
        '  "name": "my-worker",',
        '  "main": "index.ts",',
        '  "services": [',
        '    { "binding": "SELF", "service": "my-worker", "entrypoint": "BindingEntrypoint" },',
        '  ],',
        '}',
      ].join('\n'),
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    // Base class imported from another module, so only the config self-binding
    // identifies `BindingEntrypoint` as an entrypoint to wrap.
    const code = [
      "import { BaseEntrypoint } from './base';",
      'export class BindingEntrypoint extends BaseEntrypoint {}',
    ].join('\n');
    const result = await callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'index.ts'));

    expect(result).toBeDefined();
    expect(result.code).toContain('const __SENTRY_WRAPPED_BindingEntrypoint__ = __SENTRY__.withSentry(');
  });

  it('does not wrap an entrypoint that is neither detected nor self-bound', async () => {
    const dir = writeTempDir({
      'wrangler.json': JSON.stringify({
        name: 'worker-self',
        main: 'index.ts',
        services: [{ binding: 'OTHER', service: 'worker-x', entrypoint: 'RemoteEntry' }],
      }),
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    // Base class imported (structural blind), and the only service binding is
    // outward (names `worker-x`'s export), so there is nothing to wrap here.
    const code = ["import { BaseEntry } from './base';", 'export class RemoteEntry extends BaseEntry {}'].join('\n');
    const result = await callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'index.ts'));

    expect(result.code).toBe(`globalThis.__SENTRY_CLOUDFLARE_WORKER__ = {"name":"worker-self"};\n${code}`);
  });

  it('stores the wrangler `name` and `compatibility_date` in the entry', async () => {
    const dir = writeTempDir({
      'wrangler.json': JSON.stringify({ name: 'my-worker', main: 'index.ts', compatibility_date: '2025-06-17' }),
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'index.ts'));

    expect(result.code).toMatch(
      /^globalThis\.__SENTRY_CLOUDFLARE_WORKER__ = \{"name":"my-worker","compatibilityDate":"2025-06-17"\};\n/,
    );
    expect(result.code).toContain('__SENTRY__.withSentry(');
  });

  it('stores the wrangler `name` and `compatibility_date` in an entry that is already wrapped', async () => {
    const dir = writeTempDir({
      'wrangler.json': JSON.stringify({ name: 'my-worker', main: 'index.ts', compatibility_date: '2025-06-17' }),
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const code = [
      "import * as Sentry from '@sentry/cloudflare';",
      'export default Sentry.withSentry(() => ({}), { fetch() { return new Response("ok"); } });',
    ].join('\n');
    const result = await callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'index.ts'));

    expect(result.code).toBe(
      `globalThis.__SENTRY_CLOUDFLARE_WORKER__ = {"name":"my-worker","compatibilityDate":"2025-06-17"};\n${code}`,
    );
  });

  // An Agent is a Durable Object, so wrangler can only ever list it under
  // `durable_objects.bindings` — the base class is what tells the two apart.
  describe('Alchemy app', () => {
    async function createAlchemyPlugin(files: Record<string, string> = {}, entryName = 'index') {
      const dir = writeTempDir(files);
      const entryPath = join(dir, 'index.ts');
      const plugin = sentryCloudflareAutoInstrumentPlugin();
      await plugin.configResolved({
        root: dir,
        plugins: [{ name: 'distilled-cloudflare:options', api: { input: () => ({ [entryName]: entryPath }) } }],
      });

      const ctx = {
        parse: (c: string) => parseJS(c),
        resolve: async (source: string) => ({ id: join(dir, `${source.replace(/^\.\//, '')}.ts`) }),
      };

      return (code: string) => callTransform(plugin, ctx, code, entryPath);
    }

    it('wraps a Durable Object class and adds its export name to `_rpcTracePropagationExports`', async () => {
      const tx = await createAlchemyPlugin();

      const code = [
        "import { DurableObject } from 'cloudflare:workers';",
        'export class Counter extends DurableObject {}',
      ].join('\n');
      const result = await tx(code);

      expect(result.code).toBe(
        [
          "import * as __SENTRY__ from '@sentry/cloudflare';",
          'const __SENTRY_OPTIONS__ = (env) => { const opts = (() => undefined)(env); return { ...opts, _rpcTracePropagationExports: ["Counter"] }; };',
          "import { DurableObject } from 'cloudflare:workers';",
          'export { __SENTRY_WRAPPED_Counter__ as Counter };',
          'class Counter extends DurableObject {}',
          'const __SENTRY_WRAPPED_Counter__ = __SENTRY__.instrumentDurableObjectWithSentry(__SENTRY_OPTIONS__, Counter);',
          '',
        ].join('\n'),
      );
    });

    it('wraps a Workflow class', async () => {
      const tx = await createAlchemyPlugin();

      const code = [
        "import { WorkflowEntrypoint } from 'cloudflare:workers';",
        'export class OrderWorkflow extends WorkflowEntrypoint {}',
      ].join('\n');
      const result = await tx(code);

      expect(result.code).toBe(
        [
          "import * as __SENTRY__ from '@sentry/cloudflare';",
          "import { WorkflowEntrypoint } from 'cloudflare:workers';",
          'export { __SENTRY_WRAPPED_OrderWorkflow__ as OrderWorkflow };',
          'class OrderWorkflow extends WorkflowEntrypoint {}',
          'const __SENTRY_WRAPPED_OrderWorkflow__ = __SENTRY__.instrumentWorkflowWithSentry(() => undefined, OrderWorkflow);',
          '',
        ].join('\n'),
      );
    });

    it('wraps an Agent', async () => {
      const tx = await createAlchemyPlugin();
      const code = ["import { Agent } from 'agents';", 'export class MyAgent extends Agent {}'].join('\n');

      const result = await tx(code);

      expect(result.code).toBe(
        [
          "import * as __SENTRY__ from '@sentry/cloudflare';",
          'const __SENTRY_OPTIONS__ = (env) => { const opts = (() => undefined)(env); return { ...opts, _rpcTracePropagationExports: ["MyAgent"] }; };',
          "import { Agent } from 'agents';",
          'export { __SENTRY_WRAPPED_MyAgent__ as MyAgent };',
          'class MyAgent extends Agent {}',
          'const __SENTRY_WRAPPED_MyAgent__ = __SENTRY__.instrumentAgentWithSentry(__SENTRY_OPTIONS__, MyAgent);',
          '',
        ].join('\n'),
      );
    });

    it('wraps an Agent that the entry re-exports from another module', async () => {
      const tx = await createAlchemyPlugin({
        'agent.ts': ["import { Agent } from 'agents';", 'export class MyAgent extends Agent {}'].join('\n'),
      });

      const result = await tx("export { MyAgent } from './agent';");

      expect(result.code).toBe(
        [
          "import * as __SENTRY__ from '@sentry/cloudflare';",
          'const __SENTRY_OPTIONS__ = (env) => { const opts = (() => undefined)(env); return { ...opts, _rpcTracePropagationExports: ["MyAgent"] }; };',
          "import { MyAgent as __SENTRY_REEXPORT_MyAgent__ } from './agent';",
          'const __SENTRY_WRAPPED_MyAgent__ = __SENTRY__._INTERNAL_wrapUnlessInstrumented(__SENTRY__.instrumentAgentWithSentry, __SENTRY_OPTIONS__, __SENTRY_REEXPORT_MyAgent__);',
          'export { __SENTRY_WRAPPED_MyAgent__ as MyAgent };',
        ].join('\n'),
      );
    });

    it('wraps a Durable Object that the entry re-exports from another module', async () => {
      const tx = await createAlchemyPlugin({
        'counter.ts': [
          "import { DurableObject } from 'cloudflare:workers';",
          'export class Counter extends DurableObject {}',
        ].join('\n'),
      });

      const result = await tx("export { Counter } from './counter';");

      expect(result.code).toContain('_rpcTracePropagationExports: ["Counter"]');
      expect(result.code).toContain(
        '__SENTRY__._INTERNAL_wrapUnlessInstrumented(__SENTRY__.instrumentDurableObjectWithSentry, __SENTRY_OPTIONS__, __SENTRY_REEXPORT_Counter__)',
      );
    });

    it('wraps a Workflow whose base class lives in another module', async () => {
      const tx = await createAlchemyPlugin({
        'base.ts': [
          "import { WorkflowEntrypoint } from 'cloudflare:workers';",
          'export class Base extends WorkflowEntrypoint {}',
        ].join('\n'),
      });

      const result = await tx("import { Base } from './base';\nexport class OrderWorkflow extends Base {}");

      expect(result.code).toContain('__SENTRY__.instrumentWorkflowWithSentry(() => undefined, OrderWorkflow)');
    });

    it('wraps the entry of an app without `main`, which has the name that the framework gives it', async () => {
      const tx = await createAlchemyPlugin({}, 'server');

      const result = await tx('export default { fetch() {} };');

      expect(result.code).toContain('__SENTRY__.withSentry(');
    });
  });

  describe('agent classes', () => {
    const AGENT_WRANGLER = [
      'main = "index.ts"',
      '',
      '[[durable_objects.bindings]]',
      'name = "MY_AGENT"',
      'class_name = "MyAgent"',
    ].join('\n');

    /**
     * Plugin bound to a real temp directory. Sibling modules are written to disk because that is
     * how detection reads them — the plugin context intentionally exposes no `load`, since awaiting
     * it inside a transform hook deadlocks the build.
     */
    async function createAgentPlugin(files: Record<string, string>, wrangler = AGENT_WRANGLER) {
      const dir = writeTempDir({ 'wrangler.toml': wrangler, ...files });
      const plugin = sentryCloudflareAutoInstrumentPlugin();
      await plugin.configResolved({ root: dir });

      const ctx = {
        parse: (c: string) => parseJS(c),
        resolve: async (source: string) => ({ id: join(dir, `${source.replace(/^\.\//, '')}.ts`) }),
      };

      return (code: string) => callTransform(plugin, ctx, code, join(dir, 'index.ts'));
    }

    it('wraps an Agent declared in the entry with instrumentAgentWithSentry', async () => {
      const tx = await createAgentPlugin({});
      const code = ["import { Agent } from 'agents';", 'export class MyAgent extends Agent {}'].join('\n');

      const result = await tx(code);
      expect(result.code).toContain('const __SENTRY_WRAPPED_MyAgent__ = __SENTRY__.instrumentAgentWithSentry(');
      expect(result.code).not.toContain('instrumentDurableObjectWithSentry');
    });

    it('wraps an AIChatAgent subclass with instrumentAgentWithSentry', async () => {
      const tx = await createAgentPlugin({});
      const code = [
        "import { AIChatAgent } from '@cloudflare/ai-chat';",
        'export class MyAgent extends AIChatAgent {}',
      ].join('\n');

      const result = await tx(code);
      expect(result.code).toContain('const __SENTRY_WRAPPED_MyAgent__ = __SENTRY__.instrumentAgentWithSentry(');
    });

    it('wraps an Agent whose base class lives in another module', async () => {
      const tx = await createAgentPlugin({
        'base.ts': ["import { Agent } from 'agents';", 'export class MyBase extends Agent {}'].join('\n'),
      });
      const code = ["import { MyBase } from './base';", 'export class MyAgent extends MyBase {}'].join('\n');

      const result = await tx(code);
      expect(result.code).toContain('const __SENTRY_WRAPPED_MyAgent__ = __SENTRY__.instrumentAgentWithSentry(');
    });

    it('keeps the Durable Object helper for a DO whose base class lives in another module', async () => {
      const tx = await createAgentPlugin({
        'base.ts': [
          "import { DurableObject } from 'cloudflare:workers';",
          'export class MyBase extends DurableObject {}',
        ].join('\n'),
      });
      const code = ["import { MyBase } from './base';", 'export class MyAgent extends MyBase {}'].join('\n');

      const result = await tx(code);
      expect(result.code).toContain('const __SENTRY_WRAPPED_MyAgent__ = __SENTRY__.instrumentDurableObjectWithSentry(');
      expect(result.code).not.toContain('instrumentAgentWithSentry');
    });

    it('wraps an Agent imported from another module and exported by specifier', async () => {
      const tx = await createAgentPlugin({
        'agent.ts': ["import { Agent } from 'agents';", 'export class MyAgent extends Agent {}'].join('\n'),
      });
      const code = ["import { MyAgent } from './agent';", 'export { MyAgent };'].join('\n');

      const result = await tx(code);
      expect(result.code).toBe(
        [
          "import * as __SENTRY__ from '@sentry/cloudflare';",
          'const __SENTRY_OPTIONS__ = (env) => { const opts = (() => undefined)(env); return { ...opts, rpcTracePropagationBindings: ["MY_AGENT", ...(opts?.rpcTracePropagationBindings ?? [])], _rpcTracePropagationExports: ["MyAgent"] }; };',
          "import { MyAgent } from './agent';",
          'const __SENTRY_WRAPPED_MyAgent__ = __SENTRY__._INTERNAL_wrapUnlessInstrumented(__SENTRY__.instrumentAgentWithSentry, __SENTRY_OPTIONS__, MyAgent);',
          'export { __SENTRY_WRAPPED_MyAgent__ as MyAgent };',
        ].join('\n'),
      );
    });

    it('wraps an Agent re-exported straight from another module', async () => {
      const tx = await createAgentPlugin({
        'agent.ts': ["import { Agent } from 'agents';", 'export class MyAgent extends Agent {}'].join('\n'),
      });
      const code = "export { MyAgent } from './agent';";

      const result = await tx(code);
      expect(result.code).toBe(
        [
          "import * as __SENTRY__ from '@sentry/cloudflare';",
          'const __SENTRY_OPTIONS__ = (env) => { const opts = (() => undefined)(env); return { ...opts, rpcTracePropagationBindings: ["MY_AGENT", ...(opts?.rpcTracePropagationBindings ?? [])], _rpcTracePropagationExports: ["MyAgent"] }; };',
          "import { MyAgent as __SENTRY_REEXPORT_MyAgent__ } from './agent';",
          'const __SENTRY_WRAPPED_MyAgent__ = __SENTRY__._INTERNAL_wrapUnlessInstrumented(__SENTRY__.instrumentAgentWithSentry, __SENTRY_OPTIONS__, __SENTRY_REEXPORT_MyAgent__);',
          'export { __SENTRY_WRAPPED_MyAgent__ as MyAgent };',
        ].join('\n'),
      );
    });

    it('keeps the Durable Object helper for a re-exported plain Durable Object', async () => {
      const tx = await createAgentPlugin({
        'do.ts': [
          "import { DurableObject } from 'cloudflare:workers';",
          'export class MyAgent extends DurableObject {}',
        ].join('\n'),
      });
      const code = "export { MyAgent } from './do';";

      const result = await tx(code);
      expect(result.code).toBe(
        [
          "import * as __SENTRY__ from '@sentry/cloudflare';",
          'const __SENTRY_OPTIONS__ = (env) => { const opts = (() => undefined)(env); return { ...opts, rpcTracePropagationBindings: ["MY_AGENT", ...(opts?.rpcTracePropagationBindings ?? [])], _rpcTracePropagationExports: ["MyAgent"] }; };',
          "import { MyAgent as __SENTRY_REEXPORT_MyAgent__ } from './do';",
          'const __SENTRY_WRAPPED_MyAgent__ = __SENTRY__._INTERNAL_wrapUnlessInstrumented(__SENTRY__.instrumentDurableObjectWithSentry, __SENTRY_OPTIONS__, __SENTRY_REEXPORT_MyAgent__);',
          'export { __SENTRY_WRAPPED_MyAgent__ as MyAgent };',
        ].join('\n'),
      );
    });

    it('does not warn about an Agent that was wrapped manually', async () => {
      const dir = writeTempDir({ 'wrangler.toml': AGENT_WRANGLER });
      const plugin = sentryCloudflareAutoInstrumentPlugin();
      await plugin.configResolved({ root: dir });

      const warnings: string[] = [];
      const code = [
        "import * as Sentry from '@sentry/cloudflare';",
        "import { Agent } from 'agents';",
        'class MyAgentBase extends Agent {}',
        'export const MyAgent = Sentry.instrumentAgentWithSentry((env) => ({}), MyAgentBase);',
      ].join('\n');

      await callTransform(
        plugin,
        { parse: (c: string) => parseJS(c), warn: (msg: string) => warnings.push(msg) },
        code,
        join(dir, 'index.ts'),
      );

      expect(warnings).toEqual([]);
    });
  });

  it('warns when a configured DO class cannot be wrapped', async () => {
    const dir = writeTempDir({
      'wrangler.toml': [
        'main = "index.ts"',
        '',
        '[[durable_objects.bindings]]',
        'name = "MY_DO"',
        'class_name = "MyDO"',
      ].join('\n'),
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const warnings: string[] = [];
    // A star re-export names nothing, so there is no specifier to re-point at a wrapper.
    const code = "export * from './do';";
    await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c), warn: (msg: string) => warnings.push(msg) },
      code,
      join(dir, 'index.ts'),
    );

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('MyDO');
  });

  it('wraps named entrypoints a host adapter appends to the Cloudflare worker-entry facade', async () => {
    const dir = writeTempDir({
      'wrangler.toml': 'main = "index.ts"',
      'instrument.server.ts': 'export default () => ({ dsn: "x" });',
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, plugins: [{ name: 'vinext:config' }] });
    const resolve = vi.fn().mockResolvedValue({ id: join(dir, 'node_modules/@sentry/nextjs/cloudflare.js') });

    // The statement `workersCacheCdnAdapter()` of `@vinext/cloudflare` appends.
    const adapter = JSON.stringify(join(dir, 'node_modules/@vinext/cloudflare/dist/cache/cdn-adapter.worker.js'));
    const code = [
      'import * as mod from "virtual:cloudflare/user-entry";',
      'export * from "virtual:cloudflare/user-entry";',
      'export default mod.default ?? {};',
      `export { VinextCachedResponse, VinextUncachedResponse } from ${adapter};`,
    ].join('\n');

    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c), resolve },
      code,
      '\0virtual:cloudflare/worker-entry',
    );

    const instrumentImport = join(dir, 'instrument.server.ts').replace(/\\/g, '/');
    expect(result.code).toBe(
      [
        "import * as __SENTRY__ from '@sentry/nextjs/cloudflare';",
        `import __SENTRY_OPTIONS_CALLBACK__ from '${instrumentImport}';`,
        'import * as mod from "virtual:cloudflare/user-entry";',
        'export * from "virtual:cloudflare/user-entry";',
        'export default mod.default ?? {};',
        `import { VinextCachedResponse as __SENTRY_REEXPORT_VinextCachedResponse__ } from ${adapter};`,
        'const __SENTRY_WRAPPED_VinextCachedResponse__ = __SENTRY__._INTERNAL_wrapUnlessInstrumented(__SENTRY__.withSentry, __SENTRY_OPTIONS_CALLBACK__, __SENTRY_REEXPORT_VinextCachedResponse__);',
        `import { VinextUncachedResponse as __SENTRY_REEXPORT_VinextUncachedResponse__ } from ${adapter};`,
        'const __SENTRY_WRAPPED_VinextUncachedResponse__ = __SENTRY__._INTERNAL_wrapUnlessInstrumented(__SENTRY__.withSentry, __SENTRY_OPTIONS_CALLBACK__, __SENTRY_REEXPORT_VinextUncachedResponse__);',
        'export { __SENTRY_WRAPPED_VinextCachedResponse__ as VinextCachedResponse, __SENTRY_WRAPPED_VinextUncachedResponse__ as VinextUncachedResponse };',
      ].join('\n'),
    );
    expect(resolve).toHaveBeenCalledWith('@sentry/nextjs/cloudflare', join(dir, 'index.ts'));
  });

  it('leaves the Cloudflare worker-entry facade alone when no named entrypoint was appended', async () => {
    const dir = writeTempDir({ 'wrangler.toml': 'main = "index.ts"' });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const code = [
      'import * as mod from "virtual:cloudflare/user-entry";',
      'export * from "virtual:cloudflare/user-entry";',
      'export default mod.default ?? {};',
    ].join('\n');
    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c) },
      code,
      '\0virtual:cloudflare/worker-entry',
    );

    expect(result).toBeNull();
  });

  it('does not warn for a shim that re-exports everything from a query variant of the entry', async () => {
    const dir = writeTempDir({
      'wrangler.toml': [
        'main = "index.ts"',
        '',
        '[[durable_objects.bindings]]',
        'name = "MY_DO"',
        'class_name = "MyDO"',
      ].join('\n'),
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const entry = join(dir, 'index.ts').replace(/\\/g, '/');
    const original = JSON.stringify(`${entry}?sentry-tunnel-original`);
    const warnings: string[] = [];
    const ctx = { parse: (c: string) => parseJS(c), warn: (msg: string) => warnings.push(msg) };

    const originalResult = await callTransform(
      plugin,
      ctx,
      'export class MyDO {}\nexport default { fetch() {} };',
      `${entry}?sentry-tunnel-original`,
    );
    const shimResult = await callTransform(
      plugin,
      ctx,
      `export * from ${original};\nexport { default } from ${original};`,
      entry,
    );

    expect(originalResult.code).toContain('instrumentDurableObjectWithSentry(');
    expect(shimResult.code).toContain('_INTERNAL_wrapUnlessInstrumented(');
    expect(warnings).toEqual([]);
  });

  it('wraps the default export only once when the shim wraps the default export of the entry', async () => {
    const dir = writeTempDir({ 'wrangler.toml': 'main = "index.ts"' });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const entry = join(dir, 'index.ts').replace(/\\/g, '/');
    const original = JSON.stringify(`${entry}?sentry-tunnel-original`);
    const ctx = { parse: (c: string) => parseJS(c) };

    const originalResult = await callTransform(
      plugin,
      ctx,
      'export default { fetch() {} };',
      `${entry}?sentry-tunnel-original`,
    );
    const shimResult = await callTransform(
      plugin,
      ctx,
      [
        `import serverEntry from ${original};`,
        `export * from ${original};`,
        "export default addReleaseMetaTag(serverEntry, 'release');",
      ].join('\n'),
      entry,
    );

    expect(originalResult.code).toContain('__SENTRY__.withSentry(');
    expect(shimResult?.code ?? '').not.toContain('withSentry');
    expect(shimResult?.code ?? '').not.toContain('_INTERNAL_wrapUnlessInstrumented');
  });
});

describe('wranglerConfigPath option', () => {
  it('reads a custom-named wrangler config (e.g. wrangler.agent.jsonc)', async () => {
    const dir = writeTempDir({ 'wrangler.agent.jsonc': '{ "main": "src/agent.ts" }' });
    const plugin = sentryCloudflareAutoInstrumentPlugin({ wranglerConfigPath: './wrangler.agent.jsonc' });
    await plugin.configResolved({ root: dir });

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'src/agent.ts'));

    expect(result).toBeDefined();
    expect(result.code).toBe(
      [
        "import * as __SENTRY__ from '@sentry/cloudflare';",
        'var __SENTRY_DEFAULT_EXPORT__ = { fetch() { return new Response("ok"); } };',
        'export { __SENTRY_DEFAULT_EXPORT__ as default };',
        '__SENTRY_DEFAULT_EXPORT__ = __SENTRY__.withSentry(() => undefined, __SENTRY_DEFAULT_EXPORT__);',
      ].join('\n'),
    );
  });

  it('prefers the explicit path over default-name configs', async () => {
    const dir = writeTempDir({
      'wrangler.toml': 'main = "src/default.ts"',
      'wrangler.agent.jsonc': '{ "main": "src/agent.ts" }',
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin({ wranglerConfigPath: 'wrangler.agent.jsonc' });
    await plugin.configResolved({ root: dir });

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const tx = (id: string) => callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, id);

    // The probed default config's entry must not be treated as the worker entry…
    expect(await tx(join(dir, 'src/default.ts'))).toBeNull();
    // …while the explicit config's entry is.
    expect(await tx(join(dir, 'src/agent.ts'))).toBeDefined();
  });

  it('warns with only the basename when the explicit path cannot be read', async () => {
    const dir = writeTempDir({});
    const warnings: string[] = [];
    const plugin = sentryCloudflareAutoInstrumentPlugin({ wranglerConfigPath: 'nested/dir/wrangler.agent.jsonc' });
    await plugin.configResolved({ root: dir, logger: { warn: msg => warnings.push(msg) } });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('wrangler.agent.jsonc');
    // The full path may leak a location the user doesn't want in build logs.
    expect(warnings[0]).not.toContain('nested/dir');
  });

  it('hints at the option when no default-named config is found', async () => {
    const dir = writeTempDir({});
    const warnings: string[] = [];
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, logger: { warn: msg => warnings.push(msg) } });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('`wranglerConfigPath`');
  });
});

describe('cloudflare.config.ts', () => {
  const code = 'export class Counter {}\nexport default { fetch() { return new Response("ok"); } };';

  beforeEach(() => {
    loadAndParseConfig.mockReset();
  });

  it('wraps the entrypoint and the exports of a cloudflare.config.ts', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({
      config: {
        worker: {
          name: 'my-worker',
          compatibilityDate: '2026-11-01',
          entrypoint: join(dir, 'src/index.ts'),
          exports: { Counter: { type: 'durable-object', storage: 'sqlite' } },
        },
      },
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, mode: 'production' });

    const result = await callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'src/index.ts'));

    expect(loadAndParseConfig).toHaveBeenCalledWith(join(dir, 'cloudflare.config.ts'), {
      mode: 'production',
      isPreview: false,
    });
    expect(result.code).toBe(
      [
        'globalThis.__SENTRY_CLOUDFLARE_WORKER__ = {"name":"my-worker","compatibilityDate":"2026-11-01"};',
        "import * as __SENTRY__ from '@sentry/cloudflare';",
        'const __SENTRY_OPTIONS__ = (env) => { const opts = (() => undefined)(env); return { ...opts, _rpcTracePropagationExports: ["Counter"] }; };',
        'export { __SENTRY_WRAPPED_Counter__ as Counter };',
        'class Counter {}',
        'const __SENTRY_WRAPPED_Counter__ = __SENTRY__.instrumentDurableObjectWithSentry(__SENTRY_OPTIONS__, Counter);',
        '',
        'var __SENTRY_DEFAULT_EXPORT__ = { fetch() { return new Response("ok"); } };',
        'export { __SENTRY_DEFAULT_EXPORT__ as default };',
        '__SENTRY_DEFAULT_EXPORT__ = __SENTRY__.withSentry(__SENTRY_OPTIONS__, __SENTRY_DEFAULT_EXPORT__);',
      ].join('\n'),
    );
  });

  it('does not turn on RPC trace propagation for the export names of a workflow and a named entrypoint', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({
      config: {
        worker: {
          name: 'my-worker',
          entrypoint: join(dir, 'src/index.ts'),
          exports: { OrderWorkflow: { type: 'workflow', name: 'order-workflow' }, Greeter: { type: 'worker' } },
        },
      },
    });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c) },
      'export class OrderWorkflow {}\nexport class Greeter {}',
      join(dir, 'src/index.ts'),
    );

    expect(result.code).toContain('__SENTRY__.instrumentWorkflowWithSentry(() => undefined, OrderWorkflow);');
    expect(result.code).toContain('__SENTRY__.withSentry(() => undefined, Greeter);');
    expect(result.code).not.toContain('rpcTracePropagationBindings');
    expect(result.code).not.toContain('_rpcTracePropagationExports');
  });

  it('prefers cloudflare.config.ts over a wrangler config', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '', 'wrangler.toml': 'main = "src/wrangler.ts"' });
    loadAndParseConfig.mockResolvedValue({ config: { worker: { entrypoint: join(dir, 'src/index.ts') } } });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const tx = (id: string) => callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, id);

    expect(await tx(join(dir, 'src/wrangler.ts'))).toBeNull();
    expect((await tx(join(dir, 'src/index.ts'))).code).toContain('__SENTRY__.withSentry(');
  });

  it('reads the wrangler config of `wranglerConfigPath` instead of cloudflare.config.ts', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '', 'wrangler.agent.jsonc': '{ "main": "src/agent.ts" }' });
    const plugin = sentryCloudflareAutoInstrumentPlugin({ wranglerConfigPath: 'wrangler.agent.jsonc' });
    await plugin.configResolved({ root: dir });

    const result = await callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'src/agent.ts'));

    expect(loadAndParseConfig).not.toHaveBeenCalled();
    expect(result.code).toContain('__SENTRY__.withSentry(');
  });

  it('warns and leaves the entry unchanged when cloudflare.config.ts does not load', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '', 'wrangler.toml': 'main = "src/index.ts"' });
    loadAndParseConfig.mockRejectedValue(new Error("Cannot find package '@cloudflare/config'"));
    const warnings: string[] = [];
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, logger: { warn: msg => warnings.push(msg) } });

    expect(warnings).toEqual([
      '[sentry] Could not load `cloudflare.config.ts`, auto-instrumentation disabled: ' +
        "Cannot find package '@cloudflare/config'",
    ]);
    await expect(
      callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, join(dir, 'src/index.ts')),
    ).resolves.toBeNull();
  });
});

describe('native Void app', () => {
  const entryCode = 'export default class extends WorkerEntrypoint { fetch(request) { return handle(request); } }';

  it('wraps the generated entry with the options file from the Vite root, without a wrangler config', async () => {
    const dir = writeTempDir({ 'instrument.server.ts': 'export default env => ({ dsn: env.SENTRY_DSN });' });
    const warnings: string[] = [];
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({
      root: dir,
      plugins: [{ name: 'void:routing' }],
      logger: { warn: msg => warnings.push(msg) },
    });

    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c) },
      entryCode,
      join(dir, '.void/entry.ts'),
    );

    expect(warnings).toEqual([]);
    expect(result.code).toBe(
      [
        "import * as __SENTRY__ from '@sentry/cloudflare';",
        "import __SENTRY_OPTIONS_CALLBACK__ from '../instrument.server.ts';",
        `var __SENTRY_DEFAULT_EXPORT__ = { default: ${entryCode.replace('export default ', '')} }.default;`,
        'export { __SENTRY_DEFAULT_EXPORT__ as default };',
        '__SENTRY_DEFAULT_EXPORT__ = __SENTRY__.withSentry(__SENTRY_OPTIONS_CALLBACK__, __SENTRY_DEFAULT_EXPORT__);',
      ].join('\n'),
    );
  });

  it('uses the generated entry and the settings of a wrangler config that names another `main`', async () => {
    const dir = writeTempDir({ 'wrangler.toml': 'name = "void-app"\nmain = "src/index.ts"' });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, plugins: [{ name: 'void:routing' }] });
    const tx = (id: string) => callTransform(plugin, { parse: (c: string) => parseJS(c) }, entryCode, id);

    expect(await tx(join(dir, 'src/index.ts'))).toBeNull();
    expect((await tx(join(dir, '.void/entry.ts'))).code).toContain('"name":"void-app"');
  });

  it('wraps the Durable Objects of the wrangler config that Void generates', async () => {
    const dir = writeTempDir({
      '.void-wrangler.jsonc': JSON.stringify({
        durable_objects: { bindings: [{ name: 'COUNTER', class_name: 'CounterDurableObject' }] },
      }),
    });
    const warn = vi.fn();
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, plugins: [{ name: 'void:routing' }] });

    const result = await callTransform(
      plugin,
      { parse: (c: string) => parseJS(c), warn },
      `export const CounterDurableObject = __voidDurableObject0.class;\n${entryCode}`,
      join(dir, '.void/entry.ts'),
    );

    expect(warn).not.toHaveBeenCalled();
    expect(result.code).toContain('rpcTracePropagationBindings: ["COUNTER",');
    expect(result.code).toContain(
      '__SENTRY__._INTERNAL_wrapUnlessInstrumented(__SENTRY__.instrumentDurableObjectWithSentry, __SENTRY_OPTIONS__, CounterDurableObject)',
    );
  });

  it('wraps a class that the `worker.exports` file re-exports, and warns about a class that no file exports', async () => {
    const dir = writeTempDir({
      '.void-wrangler.jsonc': JSON.stringify({
        name: 'void-app',
        services: [{ binding: 'ABSENT', service: 'void-app', entrypoint: 'Absent' }],
      }),
    });
    const workerExports = join(dir, 'worker.exports.ts');
    const warn = vi.fn();
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir, plugins: [{ name: 'void:routing' }] });
    const tx = (code: string, id: string) =>
      callTransform(plugin, { parse: (c: string) => parseJS(c), warn }, code, id);

    await tx(`export * from ${JSON.stringify(workerExports)};\n${entryCode}`, join(dir, '.void/entry.ts'));
    expect(warn).not.toHaveBeenCalled();

    const result = await tx("export { Other } from './other';", workerExports);

    expect(result.code).toMatch(
      /__SENTRY__\._INTERNAL_wrapUnlessInstrumented\(__SENTRY__\.withSentry, \(\) => undefined, \w*Other\w*\)/,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not auto-instrument Absent.'));
  });
});

describe('package specifier as wrangler `main`', () => {
  const MAIN = 'vinext/server/fetch-handler';
  const code = 'export default { fetch() { return new Response("ok"); } };';
  const ssr = { name: 'ssr' };

  beforeEach(() => {
    idResolver.mockReset();
  });

  async function createPlugin(files: Record<string, string> = {}) {
    const dir = writeTempDir({ 'wrangler.jsonc': JSON.stringify({ main: MAIN }), ...files });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const entryPath = join(dir, 'node_modules/vinext/dist/server/fetch-handler.js');
    idResolver.mockImplementation(async (_env: unknown, id: string) => (id === MAIN ? entryPath : undefined));
    const warn = vi.fn();
    const tx = (id: string, environment = ssr) =>
      callTransform(plugin, { parse: (c: string) => parseJS(c), warn, environment }, code, id);
    const buildStart = (resolve = vi.fn().mockResolvedValue(null)) =>
      plugin.buildStart.call({ warn, environment: ssr, resolve });

    return { tx, buildStart, entryPath, dir, warn };
  }

  it('wraps the module the specifier resolves to', async () => {
    const { tx, entryPath, dir } = await createPlugin();

    const result = await tx(entryPath);
    expect(idResolver).toHaveBeenCalledWith(ssr, MAIN, join(dir, 'wrangler.jsonc'));
    expect(result.code).toBe(
      [
        "import * as __SENTRY__ from '@sentry/cloudflare';",
        'var __SENTRY_DEFAULT_EXPORT__ = { fetch() { return new Response("ok"); } };',
        'export { __SENTRY_DEFAULT_EXPORT__ as default };',
        '__SENTRY_DEFAULT_EXPORT__ = __SENTRY__.withSentry(() => undefined, __SENTRY_DEFAULT_EXPORT__);',
      ].join('\n'),
    );
  });

  it('resolves the specifier once per environment', async () => {
    const { tx, dir } = await createPlugin();

    await tx(join(dir, 'a.js'));
    await tx(join(dir, 'b.js'));
    await tx(join(dir, 'a.js'), { name: 'rsc' });
    expect(idResolver).toHaveBeenCalledTimes(2);
    expect(idResolver).toHaveBeenCalledWith({ name: 'rsc' }, MAIN, join(dir, 'wrangler.jsonc'));
  });

  it('does not treat the specifier as a path relative to the config', async () => {
    const { tx, dir } = await createPlugin();

    expect(await tx(join(dir, MAIN))).toBeNull();
    expect(await tx(join(dir, `${MAIN}.js`))).toBeNull();
  });

  it('imports instrument.server.* from beside the wrangler config', async () => {
    const { tx, entryPath } = await createPlugin({
      'instrument.server.ts': 'export default (env) => ({ dsn: env.SENTRY_DSN });',
    });

    const result = await tx(entryPath);
    expect(result.code).toContain("import __SENTRY_OPTIONS_CALLBACK__ from '../../../../instrument.server.ts';");
    expect(result.code).toContain('__SENTRY__.withSentry(__SENTRY_OPTIONS_CALLBACK__,');
  });

  it('warns at build start when the specifier does not resolve', async () => {
    const { tx, dir, warn, buildStart } = await createPlugin();
    idResolver.mockResolvedValue(undefined);

    await buildStart();
    expect(await tx(join(dir, 'a.js'))).toBeNull();
    expect(await tx(join(dir, 'b.js'))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[sentry] Could not resolve the Worker entry "vinext/server/fetch-handler". Auto-instrumentation disabled.',
    );
  });
});

describe('virtual module as wrangler `main`', () => {
  const MAIN = 'virtual:solid-ssr-handler';
  const RESOLVED_ID = `\0${MAIN}`;
  const code = 'export default { fetch() { return new Response("ok"); } };';
  const ssr = { name: 'ssr' };

  beforeEach(() => {
    idResolver.mockReset();
    // Vite's resolver does not see virtual modules other plugins provide.
    idResolver.mockResolvedValue(undefined);
  });

  async function createPlugin(files: Record<string, string> = {}) {
    const dir = writeTempDir({ 'wrangler.jsonc': JSON.stringify({ main: MAIN }), ...files });
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const warn = vi.fn();
    // The plugin pipeline, where the plugin that serves the virtual module resolves it.
    const resolve = vi.fn(async (source: string) => (source === MAIN ? { id: RESOLVED_ID } : null));
    const context = { parse: (c: string) => parseJS(c), warn, environment: ssr, resolve };
    const buildStart = () => plugin.buildStart.call(context);
    const tx = (id: string) => callTransform(plugin, context, code, id);

    return { plugin, tx, buildStart, resolve, dir, warn };
  }

  it('wraps the module the plugin pipeline resolves `main` to', async () => {
    const { tx, buildStart, resolve, dir, warn } = await createPlugin();

    await buildStart();
    const result = await tx(RESOLVED_ID);
    expect(resolve).toHaveBeenCalledWith(MAIN, join(dir, 'wrangler.jsonc'));
    expect(result.code).toContain('__SENTRY__.withSentry(');
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not wrap other modules', async () => {
    const { tx, buildStart, dir } = await createPlugin();

    await buildStart();
    expect(await tx(join(dir, 'src/app.js'))).toBeNull();
    expect(await tx(`${RESOLVED_ID}-impl`)).toBeNull();
  });

  it('imports instrument.server.* by its absolute path', async () => {
    const { tx, buildStart, dir } = await createPlugin({
      'instrument.server.ts': 'export default (env) => ({ dsn: env.SENTRY_DSN });',
    });

    await buildStart();
    const result = await tx(RESOLVED_ID);
    expect(result.code).toContain(
      `import __SENTRY_OPTIONS_CALLBACK__ from '${join(dir, 'instrument.server.ts').replace(/\\/g, '/')}';`,
    );
  });

  it('warns at build start when no plugin resolves `main`', async () => {
    const { buildStart, resolve, warn } = await createPlugin();
    resolve.mockResolvedValue(null);

    await buildStart();
    expect(warn).toHaveBeenCalledWith(
      '[sentry] Could not resolve the Worker entry "virtual:solid-ssr-handler". Auto-instrumentation disabled.',
    );
  });

  it('does not resolve `main` in the client environment', async () => {
    const { plugin, resolve, warn } = await createPlugin();

    await plugin.buildStart.call({ warn, environment: { name: 'client' }, resolve });
    expect(resolve).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// instrument.server.* auto-detection (config from a conventional module)
// ---------------------------------------------------------------------------

describe('instrument file auto-detection', () => {
  async function createPluginWithDir(files: Record<string, string>) {
    const dir = writeTempDir(files);
    const plugin = sentryCloudflareAutoInstrumentPlugin();
    await plugin.configResolved({ root: dir });

    const mainMatch = files['wrangler.toml']?.match(/main\s*=\s*"([^"]+)"/);
    const entryPath = join(dir, mainMatch?.[1] ?? 'index.ts');

    const boundTransform = (code: string, id: string) =>
      callTransform(plugin, { parse: (c: string) => parseJS(c) }, code, id);

    return { transform: boundTransform, entryPath, dir };
  }

  it('imports the callback from an instrument.server file next to the entry', async () => {
    const { transform: tx, entryPath } = await createPluginWithDir({
      'wrangler.toml': 'main = "index.ts"',
      'instrument.server.ts': 'export default (env) => ({ dsn: env.SENTRY_DSN });',
    });

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await tx(code, entryPath)!;
    expect(result).toBeDefined();
    expect(result.code).toContain("import __SENTRY_OPTIONS_CALLBACK__ from './instrument.server.ts';");
    expect(result.code).toContain('__SENTRY__.withSentry(__SENTRY_OPTIONS_CALLBACK__,');
  });

  it('detects alternative extensions (e.g. .mjs)', async () => {
    const { transform: tx, entryPath } = await createPluginWithDir({
      'wrangler.toml': 'main = "index.ts"',
      'instrument.server.mjs': 'export default () => ({ dsn: "x" });',
    });

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await tx(code, entryPath)!;
    expect(result.code).toContain("import __SENTRY_OPTIONS_CALLBACK__ from './instrument.server.mjs';");
  });

  it('emits a resolvable import for .cjs instrument files', async () => {
    const { transform: tx, entryPath } = await createPluginWithDir({
      'wrangler.toml': 'main = "index.ts"',
      'instrument.server.cjs': 'module.exports = () => ({ dsn: "x" });',
    });

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await tx(code, entryPath)!;
    expect(result.code).toContain("import __SENTRY_OPTIONS_CALLBACK__ from './instrument.server.cjs';");
  });

  it('falls back to an env-based callback when no instrument file exists', async () => {
    const { transform: tx, entryPath } = await createPluginWithDir({ 'wrangler.toml': 'main = "index.ts"' });

    const code = 'export default { fetch() { return new Response("ok"); } };';
    const result = await tx(code, entryPath)!;
    expect(result.code).not.toContain('__SENTRY_OPTIONS_CALLBACK__');
    expect(result.code).toContain('__SENTRY__.withSentry(() => undefined,');
  });

  it('applies the detected callback to Durable Object classes too', async () => {
    const { transform: tx, entryPath } = await createPluginWithDir({
      'wrangler.toml': [
        'main = "index.ts"',
        '',
        '[[durable_objects.bindings]]',
        'name = "MY_DO"',
        'class_name = "MyDO"',
      ].join('\n'),
      'instrument.server.ts': 'export default (env) => ({ dsn: env.SENTRY_DSN });',
    });

    const code = ['class DurableObject {}', 'export class MyDO extends DurableObject {}'].join('\n');
    const result = await tx(code, entryPath)!;
    expect(result.code).toContain(
      'const __SENTRY_OPTIONS__ = (env) => { const opts = (__SENTRY_OPTIONS_CALLBACK__)(env); return { ...opts, rpcTracePropagationBindings: ["MY_DO", ...(opts?.rpcTracePropagationBindings ?? [])], _rpcTracePropagationExports: ["MyDO"] }; };',
    );
    expect(result.code).toContain('__SENTRY__.instrumentDurableObjectWithSentry(__SENTRY_OPTIONS__,');
  });
});
