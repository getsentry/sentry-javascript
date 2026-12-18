import { readdirSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { resolveSourceMapsFeatures } from '@sentry/core';
import type { NitroLike, SentryNitroOptions } from './module';

type SourceMapKind = 'unset' | 'off' | 'visible' | 'hidden' | 'inline';

type SourceMapDecision = {
  enableHidden: boolean;
  deleteAfterUpload: boolean;
  log?: { level: 'info' | 'warn'; message: string };
};

/** The options of `createSentryBuildPluginManager` from `@sentry/bundler-plugins/core` that the Nitro module sets. */
type NitroBuildPluginOptions = Pick<
  SentryNitroOptions,
  | 'org'
  | 'project'
  | 'authToken'
  | 'headers'
  | 'telemetry'
  | 'silent'
  | 'errorHandler'
  | 'debug'
  | 'release'
  | 'sourcemaps'
> & {
  url?: string;
  _metaOptions: { telemetry: { metaFramework: string } };
};

/** The parts of `@sentry/bundler-plugins/core`'s `SentryBuildPluginManager` that the Nitro module uses. */
interface NitroBuildPluginManager {
  normalizedOptions: { release: { name: string | undefined; inject: boolean | 'html' } };
  logger: { debug(message: string): void; error(message: string): void };
  telemetry: { emitBundlerPluginExecutionSignal(): Promise<void> };
  createRelease(): Promise<void>;
  injectDebugIds(buildArtifactPaths: string[]): Promise<void>;
  uploadSourcemaps(buildArtifactPaths: string[], opts?: { prepareArtifacts?: boolean }): Promise<{ uploaded: boolean }>;
  deleteArtifacts(): Promise<void>;
  sourceMaps: {
    uploadPossible: boolean;
    decide(kind: SourceMapKind, options?: { log?: boolean }): SourceMapDecision;
    logDecision(decision: SourceMapDecision): void;
    deleteFromOutput(sourceMapPaths: string[]): Promise<void>;
  };
}

/**
 * `createSentryBuildPluginManager` from `@sentry/bundler-plugins/core`. The runtime SDK passes it in, so this
 * package does not depend on the bundler plugins.
 */
export type CreateNitroBuildPluginManager = (
  options: NitroBuildPluginOptions,
  context: { buildTool: string; loggerPrefix: string },
) => NitroBuildPluginManager;

/**
 * Makes Nitro emit the server source maps Sentry needs, and uploads them from Nitro's server output on `compiled`.
 * Returns the release to set on the server, unless `release.inject` is `false`.
 *
 * The build plugin manager decides with the rules of the bundler plugins: Sentry turns hidden source maps on only
 * when Nitro's `sourcemap` is unset and the maps can be uploaded (or `sourcemaps.delete: false` keeps them), and
 * removes the maps it turned on after the upload. A `sourcemap` the user set stays.
 */
export function setupNitroSourceMaps(
  nitro: NitroLike,
  options: SentryNitroOptions,
  createBuildPluginManager: CreateNitroBuildPluginManager,
): string | undefined {
  // `compiled` fires on every rebuild under `nitro dev`, and the prerenderer builds a second Nitro app.
  if (
    nitro.options.dev ||
    nitro.options.preset === 'nitro-prerender' ||
    // TODO(v12): Remove along with `sourcemaps.disable`.
    resolveSourceMapsFeatures(options.sourcemaps).legacyDisable === true
  ) {
    return;
  }

  const manager = createBuildPluginManager(getBuildPluginOptions(options), {
    buildTool: 'nitro',
    loggerPrefix: '[sentry-nitro-module]',
  });
  const kind = getSourceMapKind(nitro);
  const decision = manager.sourceMaps.decide(kind, { log: false });

  if (kind === 'off' || kind === 'inline') {
    // The user turned the maps off on purpose, so this is only worth a note with `debug: true`.
    if (decision.log) {
      manager.logger.debug(decision.log.message);
    }
  } else {
    manager.sourceMaps.logDecision(decision);
  }

  if (decision.enableHidden) {
    nitro.options.sourcemap = 'hidden';
  }

  const hasSourceMapFiles = kind === 'visible' || kind === 'hidden' || decision.enableHidden;
  if (hasSourceMapFiles) {
    // Nitro's `sourcemapMinify` removes `sourcesContent` and empties the maps of chunks from `node_modules`.
    nitro.options.experimental = { ...nitro.options.experimental, sourcemapMinify: false };
  }

  nitro.hooks.hook('compiled', async () => {
    const serverDir = nitro.options.output.serverDir;
    const serverOutputDirs = findServerOutputDirs(nitro.options.output);
    const { upload } = resolveSourceMapsFeatures(options.sourcemaps);

    await manager.telemetry.emitBundlerPluginExecutionSignal();
    await manager.createRelease();

    if (!hasSourceMapFiles) {
      return;
    }

    // Debug IDs depend only on a file's content, so copies of the server output get the IDs of the uploaded files.
    await manager.injectDebugIds(serverOutputDirs);
    // The debug IDs are in the output already, so the upload needs no prepared copies.
    const { uploaded } = upload
      ? await manager.uploadSourcemaps([serverDir], { prepareArtifacts: false })
      : { uploaded: false };

    if (decision.deleteAfterUpload) {
      // When an upload could run, the maps stay unless it worked, so a failed upload can be retried by hand.
      // `sourcemaps.delete: true` removes them either way.
      if (!manager.sourceMaps.uploadPossible || uploaded || options.sourcemaps?.delete === true) {
        await manager.sourceMaps.deleteFromOutput(serverOutputDirs.flatMap(findSourceMapFiles));
      } else {
        manager.logger.error('The source maps were not uploaded, so they stay in the build output.');
      }
    }
    // TODO(v12): Remove along with `sourcemaps.filesToDeleteAfterUpload`, whose files this deletes.
    if (upload || options.sourcemaps?.delete === true) {
      await manager.deleteArtifacts();
    }
  });

  const { name, inject } = manager.normalizedOptions.release;
  return inject === false ? undefined : name;
}

function getBuildPluginOptions(options: SentryNitroOptions): NitroBuildPluginOptions {
  return {
    org: options.org,
    project: options.project,
    authToken: options.authToken,
    url: options.sentryUrl,
    headers: options.headers,
    telemetry: options.telemetry,
    silent: options.silent,
    errorHandler: options.errorHandler,
    debug: options.debug,
    release: options.release,
    sourcemaps: {
      ...options.sourcemaps,
      // Nitro names the sources relative to the output directory, such as `../../server/api/foo.ts`.
      rewriteSources: options.sourcemaps?.rewriteSources ?? (source => source.replace(/^(\.\.\/)+/, './')),
    },
    _metaOptions: { telemetry: { metaFramework: 'nitro' } },
  };
}

type NitroConfigLayer = {
  sourcemap?: unknown;
  rollupConfig?: { output?: { sourcemap?: unknown } };
  rolldownConfig?: { output?: { sourcemap?: unknown } };
  _meta?: unknown;
};

/**
 * Nitro resolves its options before it installs modules, and its default for `sourcemap` is `false`. So `sourcemap`
 * counts as unset when it is off and no config layer other than a preset sets it. `output.sourcemap` of the bundler
 * config overrides `sourcemap` in the build output.
 */
function getSourceMapKind(nitro: NitroLike): SourceMapKind {
  const userLayers = (nitro.options._c12?.layers ?? [])
    .map((layer): NitroConfigLayer | null | undefined => layer.config)
    .filter(config => config && !config._meta);
  const bundlerSourcemap = userLayers
    .map(config => config?.rolldownConfig?.output?.sourcemap ?? config?.rollupConfig?.output?.sourcemap)
    .find(setting => setting !== undefined);
  const sourcemap = bundlerSourcemap ?? nitro.options.sourcemap;
  const userSet = bundlerSourcemap !== undefined || userLayers.some(config => config?.sourcemap !== undefined);

  if (!sourcemap && !userSet) {
    return 'unset';
  }
  if (sourcemap === 'hidden' || sourcemap === 'inline') {
    return sourcemap;
  }
  return sourcemap ? 'visible' : 'off';
}

// The maps of the dependencies that Nitro copies into the output are not part of the build.
/**
 * The server output and the copies that presets make of it on `compiled` before this module's hook runs, such as
 * the functions of `vercel.functionRules`: everything in the output directory except the public assets.
 */
function findServerOutputDirs({ serverDir, dir, publicDir }: NitroLike['options']['output']): string[] {
  // Presets such as `cloudflare-pages` put the server inside the public assets, so there is no other server output.
  if (!dir || relative(dir, serverDir) === '' || !isInside(serverDir, dir) || (publicDir && isInside(dir, publicDir))) {
    return [serverDir];
  }

  return readdirSync(dir, { withFileTypes: true })
    .map(entry => (entry.isDirectory() ? join(dir, entry.name) : undefined))
    .filter((entryDir): entryDir is string => !!entryDir && !(publicDir && isInside(publicDir, entryDir)));
}

function isInside(path: string, dir: string): boolean {
  const relativePath = relative(dir, path);
  return !relativePath.startsWith('..') && !isAbsolute(relativePath);
}

function findSourceMapFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.map') && !file.split(/[\\/]/).includes('node_modules'))
    .map(file => join(dir, file));
}
