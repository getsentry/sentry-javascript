import { existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BuildTimeOptionsBase } from '@sentry/core';
import { stringifyForCodeInjection } from '@sentry/core';
import { sentryOrchestrionPlugin } from '../orchestrion/bundler/rollup';
import type { CreateNitroBuildPluginManager } from './sourceMaps';
import { setupNitroSourceMaps } from './sourceMaps';

/**
 * Options of the Sentry Nitro module. `Sentry.init()` options go in `sentry.server.config.ts`.
 */
export type SentryNitroOptions = Pick<
  BuildTimeOptionsBase,
  | 'org'
  | 'project'
  | 'authToken'
  | 'sentryUrl'
  | 'headers'
  | 'telemetry'
  | 'silent'
  | 'errorHandler'
  | 'debug'
  | 'release'
  | 'sourcemaps'
  | 'buildTimeInstrumentation'
> & {
  /**
   * The file that calls `Sentry.init()` on the server, relative to Nitro's root directory. The module imports it
   * from a Nitro plugin that runs before every other plugin. Set to `false` to import nothing, for example when
   * `Sentry.init()` runs elsewhere.
   *
   * @default `sentry.server.config.{ts,js,mjs,cjs,mts,cts}` in Nitro's root directory, when it exists
   */
  serverConfigFile?: string | false;
};

export type NitroBundlerConfig = { plugins?: unknown };

type NitroBuildConfig = { builder?: string; rollup?: NitroBundlerConfig; rolldown?: NitroBundlerConfig };

/**
 * The parts of a Nitro instance that the module reads or changes. Nitro is not a dependency of this package, so
 * this stands in for `nitro/types`' `Nitro`, which must stay assignable to it.
 */
export interface NitroLike {
  options: {
    rootDir: string;
    dev?: boolean;
    builder?: unknown;
    preset?: string;
    modules?: unknown[];
    plugins: string[];
    scanDirs: string[];
    tracingChannel?: unknown;
    cache?: unknown;
    virtual: Record<string, string | (() => string | Promise<string>)>;
    // `{ runner?: string }` in Nitro 3. Nitro 2 has no `runner`, and a narrower type fails for its `Nitro`.
    devServer?: object;
    // Nitro types it as `boolean`, but passes it on to the bundler, which also takes `'hidden'` and `'inline'`.
    sourcemap?: unknown;
    experimental?: { sourcemapMinify?: false };
    output: { serverDir: string; dir?: string; publicDir?: string };
    // The result of c12's `loadConfig`, which Nitro loads its config with: one layer per config source, such as the
    // overrides passed to `createNitro`, `nitro.config.ts` and presets, before Nitro merges in its defaults.
    // A narrower `config` type fails TypeScript's weak type check for the `Nitro` that `@sentry/nuxt` passes in.
    _c12?: { layers?: Array<{ config?: object | null }> };
  };
  meta?: { version?: string };
  logger: { warn: (message: string) => void };
  hooks: {
    hook(name: 'build:config', callback: (nitro: unknown, config: NitroBuildConfig) => void): unknown;
    hook(name: 'rollup:before', callback: (nitro: unknown, config: NitroBundlerConfig) => void): unknown;
    hook(name: 'compiled', callback: (nitro: unknown) => Promise<void>): unknown;
  };
}

/** A Nitro module, in the shape Nitro installs from `modules` or from the `nitro` property of a Vite plugin. */
export interface SentryNitroModule {
  name: string;
  setup: (nitro: NitroLike) => void;
}

interface ViteConfigLike {
  logger: { warn: (message: string) => void };
}

/** A runtime whose SDK runs on no other runtime. */
export type SentryNitroRuntime = 'bun' | 'deno';

interface CreateSentryNitroModuleOptions {
  /**
   * Set by `sentryVitePlugin`, whose instance wins over the ones in `modules`, and which adds the transform itself.
   */
  installedBy?: 'module' | 'vite';
  /**
   * `createSentryBuildPluginManager` from `@sentry/bundler-plugins/core`, which the module uploads the server source
   * maps with. Without it, the module leaves source maps and the release alone.
   */
  createBuildPluginManager?: CreateNitroBuildPluginManager;
  /**
   * The entry point of the SDK's `sentryVitePlugin`, such as `@sentry/node/vite`. With it, the module warns in an app
   * built with `nitro/vite`, where that plugin should set Sentry up instead.
   */
  vitePluginEntry?: string;
  /**
   * The only runtime the SDK's `init()` works on. The module imports the server config only where Nitro runs the server
   * on it, because `nitro dev` and prerendering run the server on the runtime of the Nitro CLI, which is often Node.
   */
  runtime?: SentryNitroRuntime;
}

interface SentryNitroInstance {
  // Nitro deep-clones its config, and with it the instances in `modules`, so they are told apart by this id.
  id: symbol;
  installedBy: 'module' | 'vite';
}

// `Symbol.for`, so that instances from different copies of the SDK recognize each other.
const SENTRY_NITRO_INSTANCE = Symbol.for('sentry.nitro.instance');

const RUNTIME_PLUGIN_ID = '#sentry/nitro-plugin';
const RELEASE_MODULE_ID = '#sentry/nitro-release';
const NITRO_CACHE_MODULE_ID = '#nitro/virtual/cache';
// Nitro resolves the imports of its own cache module only from virtual modules with this prefix.
const ORIGINAL_CACHE_MODULE_ID = '#nitro/virtual/sentry-original-cache';
const SERVER_CONFIG_FILE_NAME = 'sentry.server.config';
const SERVER_CONFIG_FILE_EXTENSIONS = ['ts', 'js', 'mjs', 'cjs', 'mts', 'cts'];
// The names `sentryOrchestrionPlugin` returns, with and without `buildTimeInstrumentation`.
const ORCHESTRION_PLUGIN_NAMES = ['code-transformer', 'sentry-orchestrion-disabled'];

/**
 * Creates the Sentry Nitro module. In one Nitro app, only one instance does anything; see {@link getActiveInstance}.
 */
export function createSentryNitroModule(
  options: SentryNitroOptions,
  { installedBy = 'module', createBuildPluginManager, vitePluginEntry, runtime }: CreateSentryNitroModuleOptions = {},
): SentryNitroModule {
  const instance: SentryNitroInstance = { id: Symbol('sentry.nitro.instance'), installedBy };

  return {
    name: 'sentry',
    [SENTRY_NITRO_INSTANCE]: instance,
    setup(nitro) {
      const activeInstance = getActiveInstance(nitro, instance);
      if (activeInstance.id !== instance.id) {
        nitro.logger.warn(duplicateInstanceWarning(activeInstance, instance));
        return;
      }

      if (vitePluginEntry && nitro.options.builder === 'vite') {
        nitro.logger.warn(
          `[Sentry] This Nitro app is built with Vite, where \`sentryNitro()\` covers only the Nitro server: client source maps are not uploaded, and dependencies bundled into SSR services are not instrumented. Use \`sentryVitePlugin\` from \`${vitePluginEntry}\` in your Vite config instead, and remove \`sentryNitro()\` from \`modules\` in your Nitro config.`,
        );
      }

      enableNitroTracingChannels(nitro);
      addNitroCacheInstrumentation(nitro, getRuntimePluginPath());

      if (installedBy === 'module' && options.buildTimeInstrumentation !== false) {
        addOrchestrionTransform(nitro);
      }

      const release = createBuildPluginManager
        ? setupNitroSourceMaps(nitro, options, createBuildPluginManager)
        : undefined;
      registerRuntimePlugin(nitro, options.serverConfigFile, release, runtime);
    },
    // Only Vite calls this, when the module is in `plugins` of a Vite config, where Nitro never sees it.
    configResolved(config: ViteConfigLike) {
      if (vitePluginEntry) {
        config.logger.warn(
          `[Sentry] \`sentryNitro()\` does nothing in \`plugins\` of your Vite config, because it is a Nitro module. Use \`sentryVitePlugin\` from \`${vitePluginEntry}\` there instead.`,
        );
      }
    },
  } as SentryNitroModule;
}

function getInstance(mod: unknown): SentryNitroInstance | undefined {
  if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) {
    return undefined;
  }
  return (mod as { [SENTRY_NITRO_INSTANCE]?: SentryNitroInstance })[SENTRY_NITRO_INSTANCE];
}

/**
 * The instance that sets Sentry up for this Nitro app: the one a Vite plugin installed, otherwise the first one in
 * `modules`. Nitro's Vite plugin appends the `nitro` module of each Vite plugin to `modules` before Nitro installs
 * any, so every instance sees all of them. Options are never merged.
 */
function getActiveInstance(nitro: NitroLike, self: SentryNitroInstance): SentryNitroInstance {
  const instances = (nitro.options.modules ?? []).map(getInstance).filter(instance => instance !== undefined);
  if (!instances.some(instance => instance.id === self.id)) {
    instances.push(self);
  }
  return instances.find(instance => instance.installedBy === 'vite') ?? instances[0] ?? self;
}

function duplicateInstanceWarning(active: SentryNitroInstance, self: SentryNitroInstance): string {
  const activeName = active.installedBy === 'vite' ? '`sentryVitePlugin`' : 'the first `sentryNitro()` in `modules`';
  const removeHint =
    active.installedBy === 'vite' && self.installedBy === 'module'
      ? ' Remove `sentryNitro()` from `modules` in your Nitro config.'
      : '';
  return `[Sentry] Sentry is set up more than once in this Nitro app. Only ${activeName} sets it up, with its own options; this instance does nothing.${removeHint}`;
}

/**
 * Turns on Nitro's `tracingChannel` option, so h3, srvx, unstorage and db0 publish the tracing channels that
 * `nitroIntegration` subscribes to.
 *
 * Nitro resolves the option before it installs modules, so this does what its resolver does
 * (`src/config/resolvers/tracing.ts` in nitrojs/nitro). Its virtual modules read the option only when they render,
 * during the build. An option that is already set stays as it is, such as a user's `false`.
 */
function enableNitroTracingChannels(nitro: NitroLike): void {
  if (nitro.options.tracingChannel !== undefined) {
    return;
  }

  nitro.options.tracingChannel = { srvx: true, h3: true, unstorage: true, db0: true };
  nitro.options.plugins.push('#nitro/virtual/tracing');
}

/**
 * Registers the Sentry runtime plugin as the first Nitro plugin. It imports the server config, so `Sentry.init()`
 * runs before the other plugins load, and then captures the errors of the app and its tasks and serves the managed
 * tunnel under the app's base path.
 *
 * The plugin is a virtual module, so it is always bundled and can import Nitro's virtual modules. The server config
 * needs no `definePlugin` and Nitro needs no `serverDir` to find it.
 *
 * A `release` is set in a module that the plugin imports before the server config, so `Sentry.init()` picks it up.
 */
function registerRuntimePlugin(
  nitro: NitroLike,
  serverConfigFile: string | false | undefined,
  release: string | undefined,
  runtime: SentryNitroRuntime | undefined,
): void {
  const configFile = serverConfigFile === false ? undefined : findServerConfigFile(nitro, serverConfigFile);
  const importedConfigFile =
    configFile && !isNitroPlugin(nitro, configFile) && canInitOnServerRuntime(nitro, runtime) ? configFile : undefined;

  if (release) {
    nitro.options.virtual[RELEASE_MODULE_ID] = () =>
      `globalThis.SENTRY_RELEASE = { id: ${stringifyForCodeInjection(release)} };\n`;
  }

  nitro.options.virtual[RUNTIME_PLUGIN_ID] = () =>
    [
      ...(release ? [`import ${stringifyForCodeInjection(RELEASE_MODULE_ID)};`] : []),
      importedConfigFile ? `import ${stringifyForCodeInjection(importedConfigFile)};` : '',
      'import { scheduledTasks, tasks } from "#nitro/virtual/tasks";',
      'import { useRuntimeConfig } from "nitro/runtime-config";',
      `import { setupSentryNitroApp } from ${stringifyForCodeInjection(getRuntimePluginPath())};`,
      'export default function sentryNitroPlugin(nitroApp) {',
      '  setupSentryNitroApp(nitroApp, tasks, useRuntimeConfig(), scheduledTasks);',
      '}',
      '',
    ].join('\n');
  nitro.options.plugins.unshift(RUNTIME_PLUGIN_ID);
}

// An absolute path, because the app depends on an SDK package, and under pnpm it can't resolve the transitive
// `@sentry/server-utils` from its root.
function getRuntimePluginPath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../integrations/nitro/runtimePlugin.js').replace(/\\/g, '/');
}

function findServerConfigFile(nitro: NitroLike, serverConfigFile: string | undefined): string | undefined {
  const { rootDir } = nitro.options;
  if (serverConfigFile === undefined) {
    return SERVER_CONFIG_FILE_EXTENSIONS.map(ext => resolve(rootDir, `${SERVER_CONFIG_FILE_NAME}.${ext}`)).find(
      existsSync,
    );
  }

  const file = resolve(rootDir, serverConfigFile);
  if (existsSync(file)) {
    return file;
  }

  nitro.logger.warn(
    `[Sentry] The \`serverConfigFile\` option points to \`${serverConfigFile}\`, but there is no file at \`${file}\`. Sentry will not be initialized on the server.`,
  );
  return undefined;
}

/**
 * Whether Nitro runs this server on the `runtime` that the SDK needs. A production server does. Nitro runs the dev
 * server and the prerenderer on the runtime of its CLI, unless the dev server has a runner for another one.
 */
function canInitOnServerRuntime(nitro: NitroLike, runtime: SentryNitroRuntime | undefined): boolean {
  const { dev, preset, devServer } = nitro.options;
  if (!runtime || (!dev && preset !== 'nitro-prerender') || runtime in process.versions) {
    return true;
  }
  if (!dev) {
    return false;
  }

  const neededRunner = `${runtime}-process`;
  const { runner }: { runner?: string } = devServer ?? {};
  if ((runner || process.env.NITRO_DEV_RUNNER) === neededRunner) {
    return true;
  }

  nitro.logger.warn(
    `[Sentry] Sentry is off in this dev server, because it does not run on ${runtime === 'bun' ? 'Bun' : 'Deno'}. To turn it on, set \`devServer: { runner: '${neededRunner}' }\` in your Nitro config.`,
  );
  return false;
}

// Nitro loads a file in one of these places as a plugin already. Importing it again would run it as a module too.
function isNitroPlugin(nitro: NitroLike, file: string): boolean {
  return (
    nitro.options.plugins.includes(file) ||
    nitro.options.scanDirs.some(dir => file.startsWith(join(dir, 'plugins') + sep))
  );
}

/**
 * Adds the orchestrion code transform to Nitro's Rollup or Rolldown build, so instrumented dependencies publish
 * `diagnostics_channel` events from the bundle.
 */
function addOrchestrionTransform(nitro: NitroLike): void {
  onNitroBundlerConfig(
    nitro,
    bundlerConfig => addOrchestrionPlugin(nitro, bundlerConfig),
    builder =>
      nitro.logger.warn(
        `[Sentry] Sentry's code transform supports only the \`rollup\` and \`rolldown\` builders, so with the \`${builder}\` builder, the dependencies bundled into the server are not instrumented.`,
      ),
  );
}

/**
 * Calls `callback` with the Rollup or Rolldown config of the Nitro server build, or `onUnsupportedBuilder` with the
 * name of any other builder.
 *
 * Nitro 3 release candidates pass the config to `build:config` and warn that `rollup:before` is deprecated. Nitro 2
 * and the Nitro 3 betas have only `rollup:before`. Nightlies keep it too, because the older ones lack `build:config`.
 */
export function onNitroBundlerConfig(
  nitro: NitroLike,
  callback: (bundlerConfig: NitroBundlerConfig) => void,
  onUnsupportedBuilder?: (builder: string) => void,
): void {
  if (!hasBuildConfigHook(nitro.meta?.version)) {
    nitro.hooks.hook('rollup:before', (_nitro, bundlerConfig) => callback(bundlerConfig));
    return;
  }

  nitro.hooks.hook('build:config', (_nitro, buildConfig) => {
    const bundlerConfig = buildConfig.rolldown ?? buildConfig.rollup;
    if (bundlerConfig) {
      callback(bundlerConfig);
    } else {
      onUnsupportedBuilder?.(buildConfig.builder ?? 'unknown');
    }
  });
}

function hasBuildConfigHook(version = ''): boolean {
  return /^3\.\d+\.\d+(?:-rc\b.*)?$/.test(version);
}

function addOrchestrionPlugin(nitro: NitroLike, bundlerConfig: NitroBundlerConfig): void {
  const plugins = flattenPlugins(bundlerConfig.plugins);
  if (plugins.some(isOrchestrionPlugin)) {
    // A file transformed twice fails the build.
    nitro.logger.warn(
      "[Sentry] Nitro's bundler config already has Sentry's code transform, for example from `sentryRollupPlugin` in `rollupConfig.plugins`. The `sentryNitro()` module does not add it again. Using `sentryNitro()` together with `sentryRollupPlugin` is not supported.",
    );
    return;
  }

  bundlerConfig.plugins = [...plugins, sentryOrchestrionPlugin()];
}

/**
 * Instruments the storage that Nitro 3 caches functions and handlers in, for the cache drivers that don't use unstorage.
 *
 * Nitro creates this storage in a virtual module and has no hook or tracing channel for it. So the build replaces that
 * module with one that re-exports it and passes the storage through the `instrumentCacheStorage(storage, driver)` export
 * of `instrumentationFile`. This happens only in apps that use the cache, because only these load the module.
 */
export function addNitroCacheInstrumentation(nitro: NitroLike, instrumentationFile: string): void {
  let originalCode = '';
  nitro.options.virtual[ORIGINAL_CACHE_MODULE_ID] = () => originalCode;

  onNitroBundlerConfig(nitro, bundlerConfig => {
    const plugin = {
      name: 'sentry-nitro-cache-instrumentation',
      transform(code: string, id: string) {
        const driver = (nitro.options.cache as { driver?: string } | undefined)?.driver ?? 'memory';
        // The `kv` driver uses unstorage, which has its own instrumentation.
        if (id !== NITRO_CACHE_MODULE_ID || driver === 'kv' || !code.includes('createCacheStorage')) {
          return null;
        }

        originalCode = code;
        const originalModule = stringifyForCodeInjection(ORIGINAL_CACHE_MODULE_ID);
        return {
          code: [
            `import { createCacheStorage as createOriginalCacheStorage } from ${originalModule};`,
            `import { instrumentCacheStorage } from ${stringifyForCodeInjection(instrumentationFile)};`,
            `export * from ${originalModule};`,
            `export const createCacheStorage = () => instrumentCacheStorage(createOriginalCacheStorage(), ${stringifyForCodeInjection(driver)});`,
            '',
          ].join('\n'),
          map: null,
        };
      },
    };
    bundlerConfig.plugins = [...flattenPlugins(bundlerConfig.plugins), plugin];
  });
}

function flattenPlugins(plugins: unknown): unknown[] {
  if (Array.isArray(plugins)) {
    return plugins.flatMap(flattenPlugins);
  }
  return plugins ? [plugins] : [];
}

function isOrchestrionPlugin(plugin: unknown): boolean {
  const name = (plugin as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' && ORCHESTRION_PLUGIN_NAMES.includes(name);
}
