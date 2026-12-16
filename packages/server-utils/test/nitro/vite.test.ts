import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VitePlugin } from '../../src/orchestrion/bundler/vite';
import { isNitroService, sentryNitroVitePlugins, skipNitroServices } from '../../src/nitro/vite';

type PluginEnvironment = Parameters<NonNullable<VitePlugin['applyToEnvironment']>>[0];
type ApplyToEnvironment = (environment: PluginEnvironment) => unknown;

function createEnvironment(name: string, consumer: 'client' | 'server', environmentNames: string[]): PluginEnvironment {
  const environments = Object.fromEntries(environmentNames.map(environmentName => [environmentName, {}]));
  return { name, config: { consumer, environments } } as unknown as PluginEnvironment;
}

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

  describe('Nitro services', () => {
    const SSR_OUT_DIR = 'node_modules/.nitro/vite/services/ssr';
    let rootDir: string;

    beforeEach(() => {
      rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-nitro-vite-'));
      fs.mkdirSync(path.join(rootDir, SSR_OUT_DIR, 'assets'), { recursive: true });
    });

    afterEach(() => {
      fs.rmSync(rootDir, { recursive: true, force: true });
    });

    function writeFile(relativePath: string, contents: string): string {
      const file = path.join(rootDir, relativePath);
      fs.writeFileSync(file, contents);
      return file;
    }

    function getServicePlugin(): VitePlugin {
      const plugin = sentryNitroVitePlugins().find(p => p.name === 'sentry-nitro-service-source-maps');
      if (!plugin) {
        throw new Error('Expected a `sentry-nitro-service-source-maps` plugin');
      }
      return plugin;
    }

    function load(id: string): Promise<unknown> {
      const context = {
        environment: {
          config: {
            root: rootDir,
            environments: {
              client: { consumer: 'client', build: { outDir: '.output/public' } },
              ssr: { consumer: 'server', build: { outDir: SSR_OUT_DIR } },
              nitro: { consumer: 'server', build: { outDir: '.output/server' } },
            },
          },
        },
      };
      return (getServicePlugin().load as unknown as (this: typeof context, id: string) => Promise<unknown>).call(
        context,
        id,
      );
    }

    it.each([
      { name: 'ssr', consumer: 'server', environments: ['client', 'ssr', 'nitro'], expected: true },
      { name: 'nitro', consumer: 'server', environments: ['client', 'ssr', 'nitro'], expected: false },
      { name: 'client', consumer: 'client', environments: ['client', 'ssr', 'nitro'], expected: false },
      { name: 'ssr', consumer: 'server', environments: ['client', 'ssr'], expected: false },
    ] as const)(
      'treats the $name environment of $environments as a service: $expected',
      ({ name, consumer, environments, expected }) => {
        expect(isNitroService(createEnvironment(name, consumer, [...environments]))).toBe(expected);
      },
    );

    // Nitro bundles a service's output again, so a debug ID injected there would end up in Nitro's output.
    it('keeps plugins out of Nitro services, and otherwise applies them where they applied before', () => {
      const [plugin] = skipNitroServices([
        { name: 'server-only', applyToEnvironment: environment => environment.config.consumer === 'server' },
      ]);
      const applyToEnvironment = plugin!.applyToEnvironment as ApplyToEnvironment;

      expect(applyToEnvironment(createEnvironment('ssr', 'server', ['client', 'ssr', 'nitro']))).toBe(false);
      expect(applyToEnvironment(createEnvironment('nitro', 'server', ['client', 'ssr', 'nitro']))).toBe(true);
      expect(applyToEnvironment(createEnvironment('client', 'client', ['client', 'ssr', 'nitro']))).toBe(false);
      expect(applyToEnvironment(createEnvironment('ssr', 'server', ['client', 'ssr']))).toBe(true);
    });

    it('composes the source maps of service chunks only in the nitro environment', () => {
      const applyToEnvironment = getServicePlugin().applyToEnvironment as ApplyToEnvironment;

      expect(applyToEnvironment(createEnvironment('nitro', 'server', ['ssr', 'nitro']))).toBe(true);
      expect(applyToEnvironment(createEnvironment('ssr', 'server', ['ssr', 'nitro']))).toBe(false);
    });

    it('loads a service chunk together with its source map', async () => {
      const map = '{"version":3,"sources":["../../../../../src/entry-server.tsx"],"mappings":"AAAA"}';
      const chunk = writeFile(`${SSR_OUT_DIR}/assets/index-BKeMB_FB.js`, 'export const handler = () => {};');
      writeFile(`${SSR_OUT_DIR}/assets/index-BKeMB_FB.js.map`, map);

      await expect(load(chunk)).resolves.toEqual({ code: 'export const handler = () => {};', map });
    });

    it('leaves a service chunk without a source map to Nitro', async () => {
      const chunk = writeFile(`${SSR_OUT_DIR}/assets/empty-BJX69BzA.js`, 'export {};');

      await expect(load(chunk)).resolves.toBeNull();
    });

    it('leaves every module to Vite before 6, which has no environments', async () => {
      const chunk = writeFile(`${SSR_OUT_DIR}/assets/index-BKeMB_FB.js`, 'export const handler = () => {};');
      writeFile(`${SSR_OUT_DIR}/assets/index-BKeMB_FB.js.map`, '{"version":3,"sources":[],"mappings":""}');
      const load = getServicePlugin().load as unknown as (this: object, id: string) => Promise<unknown>;

      await expect(load.call({}, chunk)).resolves.toBeNull();
    });

    it('leaves modules outside the service output to Nitro', async () => {
      fs.mkdirSync(path.join(rootDir, 'src'), { recursive: true });
      const module = writeFile('src/server.ts', 'export default {};');
      writeFile('src/server.ts.map', '{"version":3,"sources":[],"mappings":""}');

      await expect(load(module)).resolves.toBeNull();
    });
  });
});
