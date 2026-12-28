import { createResolver } from '@nuxt/kit';
import type { Nuxt } from '@nuxt/schema';
import { consoleSandbox } from '@sentry/core';
import { wrapNitroCloudflareEntryPlugin } from '@sentry/server-utils/nitro';
import { getNuxtBuildAssetsPath } from '../common/buildAssets';
import { skipDatabaseInstrumentation } from './databaseConfig';
import { isCloudflarePreset } from './utils';

/**
 * On a Cloudflare preset, wraps the Nitro Worker entry with `withSentry` of `@sentry/cloudflare`, which gets its
 * options from the default export of `optionsFile`, and names the transaction of each request. It also wraps the
 * Durable Object that Nitro exports with `instrumentDurableObjectWithSentry`, and turns off a
 * `sentryCloudflareNitroPlugin` of the app. It does nothing in dev and on the `cloudflare-worker` preset.
 */
export function setupCloudflareEntry(nuxt: Nuxt, optionsFile: string): void {
  nuxt.hook('nitro:init', nitro => {
    // The `cloudflare-dev` preset extends `nitro-dev`, so the dev server does not run the Worker entry.
    if (nuxt.options._prepare || nitro.options.dev || !isCloudflarePreset(nitro.options.preset)) {
      return;
    }

    // The entry of this service worker preset of Nitro 2 has no default export.
    if (nitro.options.preset.replace(/-/g, '_') === 'cloudflare_worker') {
      consoleSandbox(() => {
        console.warn(
          '[Sentry] The Worker of the `cloudflare-worker` preset has no default export, so Sentry cannot wrap it with `withSentry`. Use the `cloudflare-module` preset to set up the SDK from `sentry.cloudflare.config.ts`.',
        );
      });
      return;
    }

    nitro.options.rollupConfig ??= { output: {} };

    if (nitro.options.rollupConfig.plugins === null || nitro.options.rollupConfig.plugins === undefined) {
      nitro.options.rollupConfig.plugins = [];
    } else if (!Array.isArray(nitro.options.rollupConfig.plugins)) {
      nitro.options.rollupConfig.plugins = [nitro.options.rollupConfig.plugins];
    }

    const moduleDirResolver = createResolver(import.meta.url);
    const { baseURL, buildAssetsDir } = nuxt.options.app;
    nitro.options.rollupConfig.plugins.push(
      wrapNitroCloudflareEntryPlugin({
        entry: nitro.options.entry,
        optionsFile,
        wrapperModule: moduleDirResolver.resolve('./runtime/utils/wrapCloudflareEntry'),
        entryWrapperArgument: getNuxtBuildAssetsPath(baseURL, buildAssetsDir),
      }),
    );
    // Nitro runs its plugins in this order. This plugin must run first, because it tells a
    // `sentryCloudflareNitroPlugin` of the app that `withSentry` already wraps each request.
    const entryPlugin = moduleDirResolver.resolve('./runtime/plugins/cloudflare-entry.server');
    nitro.options.plugins.unshift(entryPlugin);
    // Nitro builds the prerenderer from the config of the app, which does not have the changes of this hook.
    nitro.hooks.hook('prerender:config', prerenderConfig => {
      prerenderConfig.plugins = [entryPlugin, ...(prerenderConfig.plugins ?? [])];
    });
    // db0 reads the D1 bindings from the instrumented `env`: Nitro 2 from `globalThis.__env__`, and Nitro 3 from the
    // `env` of `cloudflare:workers`, which the wrapped entry sets. So the db0 instrumentation would add a second span
    // for each D1 query.
    skipDatabaseInstrumentation(nitro, 'cloudflare-d1');
  });
}
