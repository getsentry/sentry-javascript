import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sentryNitroVitePlugins } from '../../src/nitro/vite';

const sentryNitroModule = { name: 'sentry', setup: vi.fn() };
const createSentryNitroModule = vi.fn((_options: unknown, _createOptions: unknown) => sentryNitroModule);

vi.mock('../../src/nitro/module', () => ({
  createSentryNitroModule: (options: unknown, createOptions: unknown) =>
    createSentryNitroModule(options, createOptions),
}));

describe('sentryNitroVitePlugins', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('installs the Sentry Nitro module, which handles the server source maps, through its `nitro` property', () => {
    const createBuildPluginManager = vi.fn();
    const nitroPlugin = sentryNitroVitePlugins({ serverConfigFile: 'server/sentry.ts' }, createBuildPluginManager).find(
      p => p.name === 'sentry-nitro',
    );

    expect(createSentryNitroModule).toHaveBeenCalledWith(
      { serverConfigFile: 'server/sentry.ts' },
      { installedBy: 'vite', createBuildPluginManager },
    );
    expect(nitroPlugin).toHaveProperty('nitro', sentryNitroModule);
  });

  it('keeps debug ID injection and upload of the Sentry Vite plugin out of Nitro and its services', () => {
    const skipEnvironment = vi.fn();
    const plugin = sentryNitroVitePlugins({}, vi.fn()).find(
      p => p.name === 'sentry-nitro-skip-environments',
    ) as unknown as {
      configResolved: (config: unknown) => void;
    };

    plugin.configResolved({
      plugins: [
        { name: 'other-plugin', api: { skipEnvironment: vi.fn() } },
        { name: 'sentry-vite-plugin', api: { skipEnvironment } },
      ],
    });

    expect(skipEnvironment).toHaveBeenCalledTimes(1);
    const isSkipped = skipEnvironment.mock.calls[0]![0] as (environment: unknown) => boolean;
    const environments = { client: {}, ssr: {}, worker: {}, nitro: {} };
    const environment = (name: string, outDir: string, names: object = environments) => ({
      name,
      config: { consumer: name === 'client' ? 'client' : 'server', environments: names, build: { outDir } },
    });
    expect(isSkipped(environment('nitro', '/app/.output/server'))).toBe(true);
    expect(isSkipped(environment('ssr', '/app/node_modules/.nitro/vite/services/ssr'))).toBe(true);
    expect(isSkipped(environment('ssr', 'C:\\app\\node_modules\\.nitro\\vite\\services\\ssr'))).toBe(true);
    expect(isSkipped(environment('client', '/app/.output/public'))).toBe(false);
    // A server environment that Nitro does not bundle again, such as one with its own output.
    expect(isSkipped(environment('worker', '/app/dist/worker'))).toBe(false);
    expect(isSkipped(environment('ssr', '/app/vite/services/ssr', { client: {}, ssr: {} }))).toBe(false);
  });

  it('leaves the Sentry Vite plugin alone with `sourcemaps.disable: true`', () => {
    const names = sentryNitroVitePlugins({ sourcemaps: { disable: true } }, vi.fn()).map(p => p.name);

    expect(names).toEqual(['sentry-nitro']);
  });
});
