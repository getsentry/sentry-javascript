import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { ResolvedConfig } from 'vite';
import type { VitePlugin } from '../orchestrion/bundler/vite';
import { createSentryNitroModule } from './module';
import type { SentryNitroModule, SentryNitroOptions } from './module';

export type SentryNitroVitePluginOptions = Pick<SentryNitroOptions, 'serverConfigFile'>;

/** `nitro/vite` builds the final server in an environment with this name. */
export const NITRO_ENVIRONMENT = 'nitro';

type PluginEnvironment = Parameters<NonNullable<VitePlugin['applyToEnvironment']>>[0];

/**
 * The Vite plugins that set up Sentry in a Nitro app (`nitro/vite`). They only act in a Nitro build: through the
 * `nitro` modules that `nitro/vite` installs, and in Nitro's own environment.
 */
export function sentryNitroVitePlugins(options?: SentryNitroVitePluginOptions): VitePlugin[] {
  return [sentryNitroVitePlugin(options), sentryNitroSourceMapsVitePlugin(), sentryNitroServiceSourceMapsVitePlugin()];
}

/**
 * Whether Nitro bundles the output of this environment again. With `nitro/vite`, every server environment besides
 * `nitro` is a Nitro service, such as the `ssr` environment of a framework.
 */
export function isNitroService(environment: PluginEnvironment): boolean {
  return (
    environment.name !== NITRO_ENVIRONMENT &&
    environment.config.consumer === 'server' &&
    NITRO_ENVIRONMENT in environment.config.environments
  );
}

/**
 * Keeps the given plugins out of Nitro services. Nitro bundles their output again, so debug IDs injected into a
 * service end up in Nitro's output, where Sentry would resolve them with the service's source maps instead of Nitro's.
 */
export function skipNitroServices<T extends VitePlugin>(plugins: T[]): T[] {
  return plugins.map(plugin => ({
    ...plugin,
    applyToEnvironment: (environment: PluginEnvironment) =>
      !isNitroService(environment) && (plugin.applyToEnvironment?.(environment) ?? true),
  }));
}

/**
 * Nitro reads the output of its services as plain code, so its source maps would end at that output. Loading the
 * service's source map with the code lets the bundler compose both maps to the original source files.
 */
export function sentryNitroServiceSourceMapsVitePlugin(): VitePlugin {
  return {
    name: 'sentry-nitro-service-source-maps',
    apply: 'build',
    applyToEnvironment: environment => environment.name === NITRO_ENVIRONMENT,
    async load(id) {
      // Vite before 6 ignores `applyToEnvironment` and has no environments, so there is no Nitro service either.
      const config = this.environment?.config;
      if (!config) {
        return null;
      }

      const serviceOutDirs = getNitroServiceOutDirs(config);
      if (!serviceOutDirs.some(outDir => isInDirectory(id, outDir))) {
        return null;
      }

      try {
        const [code, map] = await Promise.all([readFile(id, 'utf8'), readFile(`${id}.map`, 'utf8')]);
        return { code, map };
      } catch {
        // A chunk without a source map: let Nitro load the code as usual.
        return null;
      }
    },
  };
}

function getNitroServiceOutDirs(config: ResolvedConfig): string[] {
  if (!(NITRO_ENVIRONMENT in config.environments)) {
    return [];
  }

  return Object.entries(config.environments)
    .filter(([name, environment]) => name !== NITRO_ENVIRONMENT && environment.consumer === 'server')
    .map(([, environment]) => path.resolve(config.root, environment.build.outDir));
}

function isInDirectory(file: string, directory: string): boolean {
  const relativePath = path.relative(directory, file);
  return (
    relativePath !== '' &&
    relativePath !== '..' &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
}

/**
 * `nitro/vite` installs the `nitro` module of every Vite plugin. The other Sentry Vite plugins transform the code and
 * upload the source maps of every environment, including Nitro's, so the module only turns on the tracing channels
 * and registers the runtime plugin.
 */
function sentryNitroVitePlugin(options: SentryNitroVitePluginOptions = {}): VitePlugin & { nitro: SentryNitroModule } {
  return {
    name: 'sentry-nitro',
    nitro: createSentryNitroModule({ serverConfigFile: options.serverConfigFile }, { installedBy: 'vite' }),
  };
}

type NitroSourceMapConfig = {
  sourcemap?: unknown;
  rollupConfig?: { output?: { sourcemap?: unknown } };
  rolldownConfig?: { output?: { sourcemap?: unknown } };
};

type NitroWithSourceMapOptions = {
  options: {
    sourcemap?: unknown;
    experimental: { sourcemapMinify?: false };
    // c12 keeps each config source that Nitro merged: the `nitro()` options, `nitro.config.ts`, presets and more.
    // It is internal until Nitro exposes the layers: https://github.com/nitrojs/nitro/issues/4771
    _c12?: { layers?: { config?: NitroSourceMapConfig | null }[] };
  };
};

/**
 * Lets Vite's `build.sourcemap` control the source maps of Nitro's environments, so the Vite plugin turns on hidden
 * source maps there and uploads them like for every other environment.
 *
 * `nitro/vite` sets the `build.sourcemap` of its environments to Nitro's `sourcemap` option, `false` by default,
 * which overrides Vite's `build.sourcemap`. Unless a Nitro config source sets it, the option is unset, so the
 * environments inherit Vite's setting.
 *
 * When a Nitro config source does set it, Nitro removes `sourcesContent` from the source maps, and `mappings` from
 * maps with only `node_modules` sources, unless `experimental.sourcemapMinify` is `false`.
 */
function sentryNitroSourceMapsVitePlugin(): VitePlugin & {
  nitro: { name: string; setup: (nitro: NitroWithSourceMapOptions) => void };
} {
  return {
    name: 'sentry-nitro-source-maps',
    apply: 'build',
    nitro: {
      name: 'sentry-source-maps',
      setup(nitro) {
        nitro.options.experimental.sourcemapMinify = false;

        const layers = nitro.options._c12?.layers;
        // Without the config sources, Sentry cannot tell whether the user set Nitro's `sourcemap`.
        if (layers && !layers.some(layer => hasNitroSourceMapSetting(layer.config))) {
          nitro.options.sourcemap = undefined;
        }
      },
    },
  };
}

function hasNitroSourceMapSetting(config: NitroSourceMapConfig | null | undefined): boolean {
  return [config?.sourcemap, config?.rollupConfig?.output?.sourcemap, config?.rolldownConfig?.output?.sourcemap].some(
    setting => setting !== undefined,
  );
}
