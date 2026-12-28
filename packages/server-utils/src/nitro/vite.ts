import { resolveSourceMapsFeatures } from '@sentry/core';
import type { VitePlugin } from '../orchestrion/bundler/vite';
import { createSentryNitroModule } from './module';
import type { SentryNitroModule, SentryNitroOptions, SentryNitroRuntime } from './module';
import type { CreateNitroBuildPluginManager } from './sourceMaps';

// For `@sentry/cloudflare/vite`, which also has a CommonJS build, unlike `@sentry/server-utils/nitro`.
export { wrapNitroCloudflareEntryPlugin } from './cloudflareEntry';
export { isNitroCloudflareWorkerBuild } from './instance';
export { createSentryNitroModule } from './module';
export type { NitroLike } from './module';

export type SentryNitroVitePluginOptions = Pick<SentryNitroOptions, 'serverConfigFile'>;

/** The options of the Sentry Vite plugin (`@sentry/bundler-plugins/vite`) that the Sentry Nitro module takes. */
export type SentryVitePluginOptionsForNitro = Pick<
  SentryNitroOptions,
  'org' | 'project' | 'authToken' | 'headers' | 'telemetry' | 'silent' | 'errorHandler' | 'debug'
> & {
  url?: SentryNitroOptions['sentryUrl'];
  // The Nitro module passes both to the build plugin manager, which takes the bundler plugins' types.
  release?: unknown;
  sourcemaps?: unknown;
  nitro?: SentryNitroVitePluginOptions;
};

/** Maps the options of a `sentryVitePlugin` to those of the Sentry Nitro module. */
export function getNitroOptions(options: SentryVitePluginOptionsForNitro = {}): SentryNitroOptions {
  const { org, project, authToken, url, headers, telemetry, silent, errorHandler, debug, release, sourcemaps } =
    options;
  return {
    org,
    project,
    authToken,
    sentryUrl: url,
    headers,
    telemetry,
    silent,
    errorHandler,
    debug,
    release: release as SentryNitroOptions['release'],
    sourcemaps: sourcemaps as SentryNitroOptions['sourcemaps'],
    serverConfigFile: options.nitro?.serverConfigFile,
  };
}

/**
 * The Vite plugins that set up Sentry in a Nitro app (`nitro/vite`).
 *
 * Like without Sentry, Vite's `build.sourcemap` decides the source maps of the client and Nitro's `sourcemap` those
 * of the server. So the Sentry Vite plugin handles the client, and the Sentry Nitro module the server: the same way
 * as with the Nitro CLI.
 */
export function sentryNitroVitePlugins(
  options: SentryNitroOptions,
  createBuildPluginManager: CreateNitroBuildPluginManager | undefined,
  runtime?: SentryNitroRuntime,
): VitePlugin[] {
  const nitroPlugin: VitePlugin & { nitro: SentryNitroModule } = {
    name: 'sentry-nitro',
    nitro: createSentryNitroModule(options, { installedBy: 'vite', createBuildPluginManager, runtime }),
  };

  // TODO(v12): Keep the Sentry Vite plugin out of Nitro's environments with `sourcemaps.disable: true` too, like
  // with the options that replace it.
  if (resolveSourceMapsFeatures(options.sourcemaps).legacyDisable === true) {
    return [nitroPlugin];
  }

  return [nitroPlugin, sentryNitroSkipEnvironmentsVitePlugin()];
}

type PluginEnvironment = Parameters<NonNullable<VitePlugin['applyToEnvironment']>>[0];

/** The part of the `api` of `@sentry/bundler-plugins/vite`'s `sentry-vite-plugin` that this module calls. */
type SentryVitePluginApi = { skipEnvironment?: (predicate: (environment: PluginEnvironment) => boolean) => void };

const NITRO_ENVIRONMENT = 'nitro';

/** `nitro/vite` writes each service to `<buildDir>/vite/services/<name>` and bundles that output into its own. */
const NITRO_SERVICE_OUT_DIR = /[\\/]vite[\\/]services[\\/][^\\/]+[\\/]?$/;

/** The `nitro` environment, whose output is the server, and the services that Nitro bundles into it. */
function isNitroEnvironment(environment: PluginEnvironment): boolean {
  return (
    NITRO_ENVIRONMENT in environment.config.environments &&
    (environment.name === NITRO_ENVIRONMENT || NITRO_SERVICE_OUT_DIR.test(environment.config.build.outDir))
  );
}

/**
 * Keeps debug ID injection and the source map upload of the Sentry Vite plugin out of Nitro's environments, because
 * the Sentry Nitro module does both for the server output.
 */
function sentryNitroSkipEnvironmentsVitePlugin(): VitePlugin {
  return {
    name: 'sentry-nitro-skip-environments',
    apply: 'build',
    configResolved(config: { plugins: readonly { name: string; api?: unknown }[] }) {
      for (const plugin of config.plugins) {
        if (plugin.name === 'sentry-vite-plugin') {
          (plugin.api as SentryVitePluginApi | undefined)?.skipEnvironment?.(isNitroEnvironment);
        }
      }
    },
  };
}
