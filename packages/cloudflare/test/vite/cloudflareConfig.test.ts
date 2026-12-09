import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveCloudflareConfig } from '../../src/vite/cloudflareConfig';
import { DEFAULT_EXPORT } from '../../src/vite/wranglerConfig';

const { loadAndParseConfig } = vi.hoisted(() => ({ loadAndParseConfig: vi.fn() }));
vi.mock('@cloudflare/config', () => ({ loadAndParseConfig }));

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  loadAndParseConfig.mockReset();
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function writeTempDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'sentry-cf-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

describe('resolveCloudflareConfig', () => {
  it('returns undefined without a cloudflare.config.ts', async () => {
    const dir = writeTempDir({ 'wrangler.jsonc': '{}' });

    await expect(resolveCloudflareConfig(dir, 'production')).resolves.toBeUndefined();
    expect(loadAndParseConfig).not.toHaveBeenCalled();
  });

  it('loads cloudflare.config.ts of the root in the Vite mode', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({ config: { worker: {} } });

    const result = await resolveCloudflareConfig(dir, 'staging');

    expect(loadAndParseConfig).toHaveBeenCalledWith(join(dir, 'cloudflare.config.ts'), {
      mode: 'staging',
      isPreview: false,
    });
    expect(result).toEqual({
      config: { durableObjects: [], workflows: [], workerEntrypoints: [], sameWorkerBindings: [] },
      configPath: join(dir, 'cloudflare.config.ts'),
      configDir: dir,
    });
  });

  it('loads the config for a Preview build when Cloudflare tooling asks for one', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({ config: { worker: {} } });
    vi.stubEnv('CLOUDFLARE_PREVIEW_BUILD', 'true');

    await resolveCloudflareConfig(dir, 'production');

    expect(loadAndParseConfig).toHaveBeenCalledWith(join(dir, 'cloudflare.config.ts'), {
      mode: 'production',
      isPreview: true,
    });
  });

  it('reads the worker name, the compatibility date and the entrypoint', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({
      config: {
        worker: { name: 'my-worker', compatibilityDate: '2026-11-01', entrypoint: join(dir, 'src/index.ts') },
      },
    });

    expect((await resolveCloudflareConfig(dir, 'production'))!.config).toEqual({
      name: 'my-worker',
      compatibilityDate: '2026-11-01',
      main: join(dir, 'src/index.ts'),
      durableObjects: [],
      workflows: [],
      workerEntrypoints: [],
      sameWorkerBindings: [],
    });
  });

  it('keeps a package specifier entrypoint unchanged', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({
      config: { worker: { name: 'my-worker', entrypoint: 'vinext/server/fetch-handler' } },
    });

    expect((await resolveCloudflareConfig(dir, 'production'))!.config.main).toBe('vinext/server/fetch-handler');
  });

  it('resolves a string entrypoint from the root', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({ config: { worker: { name: 'my-worker', entrypoint: './src/index.ts' } } });

    expect((await resolveCloudflareConfig(dir, 'production'))!.config.main).toBe(join(dir, 'src/index.ts'));
  });

  it('resolves a folder entrypoint to its index file', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '', 'src/index.ts': '' });
    loadAndParseConfig.mockResolvedValue({ config: { worker: { name: 'my-worker', entrypoint: join(dir, 'src') } } });

    expect((await resolveCloudflareConfig(dir, 'production'))!.config.main).toBe(join(dir, 'src/index.ts'));
  });

  it('resolves an entrypoint without an extension to its file', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '', 'src/worker.tsx': '' });
    loadAndParseConfig.mockResolvedValue({
      config: { worker: { name: 'my-worker', entrypoint: join(dir, 'src/worker') } },
    });

    expect((await resolveCloudflareConfig(dir, 'production'))!.config.main).toBe(join(dir, 'src/worker.tsx'));
  });

  it('reads the Durable Object, Workflow and WorkerEntrypoint classes from `exports`', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({
      config: {
        worker: {
          name: 'my-worker',
          exports: {
            default: { type: 'worker' },
            Greeter: { type: 'worker' },
            Counter: { type: 'durable-object', storage: 'sqlite' },
            MyWorkflow: { type: 'workflow', name: 'my-workflow' },
          },
        },
      },
    });

    expect((await resolveCloudflareConfig(dir, 'production'))!.config).toEqual({
      name: 'my-worker',
      durableObjects: [{ name: 'Counter', className: 'Counter' }],
      workflows: [{ name: 'my-workflow', className: 'MyWorkflow' }],
      workerEntrypoints: ['Greeter'],
      sameWorkerBindings: [],
    });
  });

  it('skips Durable Object exports whose class is gone from the worker', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({
      config: {
        worker: {
          name: 'my-worker',
          exports: {
            Counter: { type: 'durable-object', storage: 'sqlite' },
            Incoming: { type: 'durable-object', state: 'expecting-transfer', transferFrom: 'other-worker' },
            Deleted: { type: 'durable-object', state: 'deleted' },
            Renamed: { type: 'durable-object', state: 'renamed', renamedTo: 'Counter' },
            Transferred: { type: 'durable-object', state: 'transferred', transferredTo: 'other-worker' },
          },
        },
      },
    });

    expect((await resolveCloudflareConfig(dir, 'production'))!.config.durableObjects).toEqual([
      { name: 'Counter', className: 'Counter' },
      { name: 'Incoming', className: 'Incoming' },
    ]);
  });

  it('reads the bindings that point at exports of this worker', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockResolvedValue({
      config: {
        worker: {
          name: 'my-worker',
          env: {
            COUNTER: { type: 'durable-object', worker: 'my-worker', exportName: 'Counter' },
            REMOTE_COUNTER: { type: 'durable-object', worker: 'other-worker', exportName: 'Counter' },
            SELF: { type: 'worker', worker: 'my-worker' },
            GREETER: { type: 'worker', worker: 'my-worker', exportName: 'Greeter' },
            API: { type: 'worker', worker: 'other-worker', exportName: 'Api' },
            CACHE: { type: 'kv' },
          },
        },
      },
    });

    expect((await resolveCloudflareConfig(dir, 'production'))!.config).toEqual({
      name: 'my-worker',
      durableObjects: [],
      workflows: [],
      workerEntrypoints: ['Greeter'],
      sameWorkerBindings: [
        { bindingName: 'COUNTER', className: 'Counter' },
        { bindingName: 'SELF', className: DEFAULT_EXPORT },
        { bindingName: 'GREETER', className: 'Greeter' },
      ],
    });
  });

  it('rejects when the config does not load', async () => {
    const dir = writeTempDir({ 'cloudflare.config.ts': '' });
    loadAndParseConfig.mockRejectedValue(new Error('Invalid `cloudflare.config.ts`'));

    await expect(resolveCloudflareConfig(dir, 'production')).rejects.toThrow('Invalid `cloudflare.config.ts`');
  });
});
