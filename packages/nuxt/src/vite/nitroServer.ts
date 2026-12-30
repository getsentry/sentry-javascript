import { fileURLToPath } from 'node:url';
import { addNitroPlugin, createResolver } from '@nuxt/kit';
import type { Nuxt } from '@nuxt/schema';
import { consoleSandbox } from '@sentry/core';
import type { Nitro } from 'nitropack/types';
import type { SentryNuxtModuleOptions } from '../common/types';
import {
  addDynamicImportEntryFileWrapper,
  addSentryTopImport,
  addServerConfigPlugin,
  addServerConfigShimWithWarning,
  addServerConfigToBuild,
} from './addServerConfig';
import { addDatabaseInstrumentation } from './databaseConfig';
import { addMiddlewareImports, addMiddlewareInstrumentation } from './middlewareConfig';
import { addCacheStorageInstrumentation, addStorageInstrumentation } from './storageConfig';
import { addRuntimeInjectionTraceDep, type ServerApi } from './utils';

type NitroModuleOptions = Omit<SentryNuxtModuleOptions, 'experimental_entrypointWrappedFunctions'> &
  Required<Pick<SentryNuxtModuleOptions, 'experimental_entrypointWrappedFunctions'>>;

/**
 * Sets up the server SDK on the Nitro side: the server config plugin, the server plugins, and the
 * middleware, storage and database instrumentation.
 *
 * Without a `serverConfigFile` (on Cloudflare, `withSentry` initializes the SDK), it sets up everything except the
 * server config.
 */
export function setupNitroServer(
  nuxt: Nuxt,
  serverApi: Exclude<ServerApi, 'nuxt'>,
  serverConfigFile: string | undefined,
  moduleOptions: NitroModuleOptions,
  hasCloudflareOptionsFile: boolean,
): void {
  const isNitroV3 = serverApi === 'nitro3';
  const moduleDirResolver = createResolver(import.meta.url);
  // oxlint-disable-next-line typescript/no-deprecated -- supported until removal
  const injectMode = moduleOptions.autoInjectServerSentry;
  // The deprecated inject modes replace the default in-bundle initialization until their removal
  const deprecatedInjectMode =
    injectMode === 'top-level-import' || injectMode === 'experimental_dynamic-import' ? injectMode : undefined;

  if (serverConfigFile && !deprecatedInjectMode) {
    addServerConfigPlugin(
      nuxt,
      serverConfigFile,
      !isNitroV3,
      hasCloudflareOptionsFile,
      moduleOptions._experimental?.vercelCronsMonitoring,
    );
  }

  if (isNitroV3) {
    addNitroPlugin(moduleDirResolver.resolve('./runtime/plugins/handler.server'));
    addNitroPlugin(moduleDirResolver.resolve('./runtime/plugins/update-route-name.server'));
  } else {
    addNitroPlugin(moduleDirResolver.resolve('./runtime/plugins/handler-legacy.server'));
    addNitroPlugin(moduleDirResolver.resolve('./runtime/plugins/update-route-name-legacy.server'));
  }

  addTunnelPlugin(serverApi);

  addNitroPlugin(moduleDirResolver.resolve('./runtime/plugins/sentry.server'));

  // Preps the middleware instrumentation module.
  addMiddlewareImports();
  addStorageInstrumentation(nuxt, !isNitroV3);
  addDatabaseInstrumentation(nuxt.options.nitro, !isNitroV3, moduleOptions);
  addRuntimeInjectionTraceDep(nuxt, isNitroV3);

  nuxt.hooks.hook('nitro:init', nitro => {
    if (nuxt.options?._prepare) {
      return;
    }

    const taskModule = nitro.options.experimental?.tasks && getTaskModuleId(nitro, isNitroV3);
    if (taskModule) {
      const pluginId = '#sentry/nuxt-nitro-tasks';
      const serverUtils = fileURLToPath(import.meta.resolve('@sentry/server-utils')).replace(/\\/g, '/');
      nitro.options.virtual[pluginId] = [
        `import { scheduledTasks, tasks } from ${JSON.stringify(taskModule)};`,
        `import { instrumentNitroTasks } from ${JSON.stringify(serverUtils)};`,
        'export default function sentryNitroTasks() { instrumentNitroTasks(tasks, scheduledTasks); }',
      ].join('\n');
      nitro.options.plugins.push(pluginId);
    }

    addMiddlewareInstrumentation(nitro, isNitroV3);

    if (isNitroV3) {
      addCacheStorageInstrumentation(nitro);
    }

    if (!serverConfigFile) {
      return;
    }

    if (deprecatedInjectMode) {
      setupDeprecatedInjectMode(nitro, deprecatedInjectMode, isNitroV3, serverConfigFile, moduleOptions);
      return;
    }

    addServerConfigShimWithWarning(nitro);

    if (moduleOptions.debug) {
      consoleSandbox(() => {
        console.log(
          `[Sentry] Bundled \`${serverConfigFile}\` into the Nitro server build. The SDK initializes itself at server startup — no \`node --import\` preload needed.`,
        );
      });
    }
  });
}

/** The virtual module that exports Nitro's task registry. nitropack renamed it in 2.10. */
function getTaskModuleId(nitro: Nitro, isNitroV3: boolean): string | undefined {
  return isNitroV3
    ? '#nitro/virtual/tasks'
    : ['#nitro-internal-virtual/tasks', '#internal/nitro/virtual/tasks'].find(id => id in nitro.options.virtual);
}

function setupDeprecatedInjectMode(
  nitro: Nitro,
  injectMode: 'top-level-import' | 'experimental_dynamic-import',
  isNitroV3: boolean,
  serverConfigFile: string,
  moduleOptions: NitroModuleOptions,
): void {
  consoleSandbox(() => {
    console.warn(
      `[Sentry] \`autoInjectServerSentry: '${injectMode}'\` is deprecated and will be removed in a future major version. The Sentry server config is bundled into the Nitro server build by default now. Remove the option to use the default behavior.`,
    );
  });

  if (injectMode === 'top-level-import') {
    // Nitro 3 (in Nuxt 5) is not bundled in dev mode, so there is no build to emit into.
    if (!(isNitroV3 && nitro.options.dev)) {
      addServerConfigToBuild(moduleOptions, nitro, serverConfigFile);
    }
    addSentryTopImport(moduleOptions, nitro);
  }

  if (injectMode === 'experimental_dynamic-import') {
    addDynamicImportEntryFileWrapper(nitro, serverConfigFile, moduleOptions);

    if (moduleOptions.debug) {
      consoleSandbox(() => {
        console.log(
          '[Sentry] Wrapping the server entry file with a dynamic `import()`, so Sentry can be preloaded before the server initializes.',
        );
      });
    }
  }
}

/**
 * Adds the plugin that sets the managed tunnel's base path. The Cloudflare setup has no server config file, so it skips
 * `setupNitroServer` and adds this on its own.
 */
export function addTunnelPlugin(serverApi: ServerApi): void {
  if (serverApi === 'nuxt') {
    return;
  }

  const moduleDirResolver = createResolver(import.meta.url);
  addNitroPlugin(
    moduleDirResolver.resolve(
      serverApi === 'nitro3' ? './runtime/plugins/tunnel.server' : './runtime/plugins/tunnel-legacy.server',
    ),
  );
}
