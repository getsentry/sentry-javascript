import type { Nuxt } from '@nuxt/schema';
import { escapeStringForRegex } from '@sentry/core';
import { INSTRUMENTED_MODULE_NAMES } from '@sentry/server-utils/orchestrion/config';
import {
  commonJSInteropOptions,
  sentryCommonJSInteropPlugin,
  sentryOrchestrionPlugin,
} from '@sentry/server-utils/orchestrion/rollup';
import type { NitroConfig } from 'nitropack';
import type { ServerApi } from './utils';
import { isCloudflarePreset } from './utils';

// ioredis requires this CommonJS helper to be bundled with it. Leaving it
// external makes Nitro resolve the default export as a namespace object.
const IORedisDependencies = ['standard-as-callback'];

const CLOUDFLARE_DC_MODULE = '@sentry/cloudflare/orchestrion-diagnostics-channel';

const MODULES_TO_BUNDLE = [...INSTRUMENTED_MODULE_NAMES, ...IORedisDependencies];

// Nuxt types the Nitro config against Nitro v2, which has neither option.
type NitroV3ExternalsConfig = { noExternals?: boolean | (string | RegExp)[]; traceDeps?: (string | RegExp)[] };

/**
 * Configures Nitro to bundle and transform dependencies that publish tracing
 * events through diagnostics channels.
 *
 * `hasServerConfig` reflects whether a `sentry.server.config` file was found. On Node the SDK is
 * initialized from that file, so orchestrion only makes sense when it exists. On Cloudflare the SDK
 * is initialized through `withSentry` or `sentryCloudflareNitroPlugin` instead (no server config file), so the
 * transform must still run there, detected via the Nitro preset.
 */
export function setupOrchestrion(
  nuxt: Nuxt,
  hasServerConfig: boolean,
  buildTimeInstrumentation?: boolean,
  serverApi?: ServerApi,
): void {
  if (buildTimeInstrumentation === false) {
    return;
  }

  nuxt.hook('nitro:config', (nitroConfig: NitroConfig) => {
    if (nuxt.options?._prepare) {
      return;
    }

    // `nuxt dev` has no bundle to transform, and inlining the CommonJS drivers into Nitro's dev
    // server breaks them (`ioredis` throws `(0, lodash_1.defaults) is not a function`).
    if (nuxt.options?.dev) {
      return;
    }

    // On Cloudflare (workerd) the SDK is initialized through `withSentry` or `sentryCloudflareNitroPlugin` (no
    // server config file), so the transform must still run there, detected via the Nitro preset.
    const isCloudflare = isCloudflarePreset(nitroConfig.preset);

    if (!hasServerConfig && !isCloudflare) {
      return;
    }

    nitroConfig.rollupConfig ??= {};

    if (nitroConfig.rollupConfig.plugins === null || nitroConfig.rollupConfig.plugins === undefined) {
      nitroConfig.rollupConfig.plugins = [];
    } else if (!Array.isArray(nitroConfig.rollupConfig.plugins)) {
      nitroConfig.rollupConfig.plugins = [nitroConfig.rollupConfig.plugins];
    }

    nitroConfig.rollupConfig.plugins.push(
      // On workerd, the facade defers the channel events of module-scope calls until a request runs.
      sentryOrchestrionPlugin(isCloudflare ? { dcModule: CLOUDFLARE_DC_MODULE } : {}),
      sentryCommonJSInteropPlugin(),
    );

    if (serverApi === 'nitro3') {
      addNitroV3NoExternals(nitroConfig);
    } else {
      const externals = (nitroConfig.externals ||= {});
      const inline = externals.inline;
      const existingInline = Array.isArray(inline) ? inline : inline ? [inline] : [];
      externals.inline = [...new Set([...existingInline, ...MODULES_TO_BUNDLE])];
    }

    // The inlined drivers `require()` CommonJS dependencies that stay external. Fix the interop
    // for those requires (see `commonJSInteropOptions`). User-provided options win.
    const commonJS = (nitroConfig.commonJS ||= {});
    const interop = commonJSInteropOptions();
    commonJS.requireReturnsDefault ??= interop.requireReturnsDefault;
    commonJS.ignoreTryCatch ??= interop.ignoreTryCatch;
  });
}

/**
 * Nitro v3 replaced `externals.inline` with `noExternals`. It bundles almost every dependency by default and keeps
 * a package external only when it is native or listed in `traceDeps`. A driver the user listed in `traceDeps` stays
 * external, because bundling it may break the app. The runtime hook of the SDK can still instrument it when
 * `Sentry.init()` runs before the driver loads.
 */
function addNitroV3NoExternals(nitroConfig: NitroV3ExternalsConfig): void {
  if (nitroConfig.noExternals === true) {
    return;
  }

  const traceDeps = nitroConfig.traceDeps ?? [];
  const isTraced = (name: string): boolean =>
    traceDeps.some(dep => (typeof dep === 'string' ? dep.replace(/\*$/, '') === name : dep.test(name)));

  nitroConfig.noExternals = [
    ...(nitroConfig.noExternals || []),
    ...MODULES_TO_BUNDLE.filter(name => !isTraced(name)).map(packageRegExp),
  ];
}

/**
 * Nitro matches a string entry anywhere in the import specifier or the resolved path, so `pg` would also bundle
 * `pg-native`, a native addon. This matches only the package itself, also on Windows paths.
 */
function packageRegExp(name: string): RegExp {
  const separator = String.raw`[/\\]`;
  const escapedName = escapeStringForRegex(name).replace(/\//g, separator);
  return new RegExp(`(?:^|${separator}node_modules${separator})${escapedName}(?:${separator}|$)`);
}
