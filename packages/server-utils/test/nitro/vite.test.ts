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

  it('installs the Sentry Nitro module through its `nitro` property', () => {
    const nitroPlugin = sentryNitroVitePlugins({ serverConfigFile: 'server/sentry.ts' }).find(
      p => p.name === 'sentry-nitro',
    );

    expect(createSentryNitroModule).toHaveBeenCalledWith(
      { serverConfigFile: 'server/sentry.ts' },
      { installedBy: 'vite' },
    );
    expect(nitroPlugin).toHaveProperty('nitro', sentryNitroModule);
  });

  describe('source maps', () => {
    function setupNitroSourceMaps(layers: { config?: Record<string, unknown> | null }[] | undefined) {
      const plugin = sentryNitroVitePlugins().find(p => p.name === 'sentry-nitro-source-maps') as unknown as {
        nitro: { setup: (nitro: unknown) => void };
      };
      const options = { sourcemap: false as boolean | undefined, experimental: {}, _c12: layers && { layers } };
      plugin.nitro.setup({ options });
      return options;
    }

    it("unsets Nitro's `sourcemap` so that the Vite config controls it", () => {
      expect(setupNitroSourceMaps([{ config: { preset: 'node-server' } }, { config: null }]).sourcemap).toBeUndefined();
    });

    it.each([
      { sourcemap: false },
      { sourcemap: true },
      { rollupConfig: { output: { sourcemap: 'hidden' } } },
      { rolldownConfig: { output: { sourcemap: false } } },
    ])("keeps Nitro's `sourcemap` when a Nitro config source sets %o", config => {
      expect(setupNitroSourceMaps([{ config: {} }, { config }]).sourcemap).toBe(false);
    });

    it("keeps Nitro's `sourcemap` without the Nitro config sources", () => {
      expect(setupNitroSourceMaps(undefined).sourcemap).toBe(false);
    });

    it.each([[[{ config: {} }]], [[{ config: { sourcemap: true } }]], [undefined]])(
      'keeps `sourcesContent` in the source maps of Nitro (layers: %o)',
      layers => {
        expect(setupNitroSourceMaps(layers).experimental).toEqual({ sourcemapMinify: false });
      },
    );
  });

  // Nitro bundles the output of its services again, so their debug IDs would end up in Nitro's output.
  it('keeps debug ID injection and upload of the Sentry Vite plugin out of Nitro services', () => {
    const skipEnvironment = vi.fn();
    const plugin = sentryNitroVitePlugins().find(p => p.name === 'sentry-nitro-source-maps') as unknown as {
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
    expect(isSkipped(environment('ssr', '/app/node_modules/.nitro/vite/services/ssr'))).toBe(true);
    expect(isSkipped(environment('ssr', 'C:\\app\\node_modules\\.nitro\\vite\\services\\ssr'))).toBe(true);
    expect(isSkipped(environment('nitro', '/app/.output/server'))).toBe(false);
    expect(isSkipped(environment('client', '/app/.output/public'))).toBe(false);
    // A server environment that Nitro does not bundle again, such as one with its own output.
    expect(isSkipped(environment('worker', '/app/dist/worker'))).toBe(false);
    expect(isSkipped(environment('ssr', '/app/vite/services/ssr', { client: {}, ssr: {} }))).toBe(false);
  });
});
