import { addNitroPlugin, createResolver } from '@nuxt/kit';
import type { Nuxt } from '@nuxt/schema';
import { consoleSandbox } from '@sentry/core';
import type { Nitro } from 'nitropack/types';
import { PROXY_RULE_ROUTE_FIELD } from '../common/proxyRouteRule';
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
  } else {
    addNitroPlugin(moduleDirResolver.resolve('./runtime/plugins/handler-legacy.server'));
  }

  addTunnelPlugin(serverApi);

  addNitroPlugin(moduleDirResolver.resolve('./runtime/plugins/sentry.server'));

  // Preps the middleware instrumentation module.
  addMiddlewareImports();
  addStorageInstrumentation(nuxt, !isNitroV3);
  addDatabaseInstrumentation(nuxt.options.nitro, !isNitroV3, moduleOptions);
  addRuntimeInjectionTraceDep(nuxt, isNitroV3);

  addRouteNamePlugin(nuxt, serverApi);

  nuxt.hooks.hook('nitro:init', nitro => {
    if (nuxt.options?._prepare) {
      return;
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

/**
 * Adds the Nitro plugin that names the root span of a request after its route.
 */
export function addRouteNamePlugin(nuxt: Nuxt, serverApi: Exclude<ServerApi, 'nuxt'>): void {
  const moduleDirResolver = createResolver(import.meta.url);

  nuxt.hooks.hook('nitro:init', nitro => {
    if (nuxt.options?._prepare) {
      return;
    }

    // First in the list, and so not with `addNitroPlugin`: the `request` hook of this plugin must run before a hook
    // of another plugin makes an in-process request.
    nitro.options.plugins.unshift(
      moduleDirResolver.resolve(`./runtime/plugins/update-route-name${serverApi === 'nitro3' ? '' : '-legacy'}.server`),
    );

    // Not in `nitro:init`: Nuxt can replace the route rules after it, for example for inline route rules of pages.
    // Nitro v2 has `build:before` only from 2.11 on, and Nitro v3 deprecates `rollup:before`.
    nitro.hooks.hook(serverApi === 'nitro3' ? 'build:before' : 'rollup:before', addRouteToProxyRules);
  });
}

/**
 * Stores the key of each `proxy` route rule in the rule, as Nitro does with `_proxyStripBase`.
 *
 * For a request, Nitro merges all rules that match the URL and does not keep their keys. The merged `proxy` options
 * come from the rule that answers, so they also have its key.
 */
function addRouteToProxyRules(nitro: Nitro): void {
  for (const [key, rule] of Object.entries(nitro.options.routeRules)) {
    if (rule.proxy) {
      // A copy, because two rules can share one object.
      rule.proxy = Object.assign({}, rule.proxy, {
        // Nitro v3 allows a method in front of the path of a key, for example `POST /api/**`.
        [PROXY_RULE_ROUTE_FIELD]: key.replace(/^[A-Za-z]+ (?=\/)/, ''),
      });
    }
  }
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
