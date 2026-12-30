import { addNitroPlugin, createResolver } from '@nuxt/kit';
import type { Nuxt } from '@nuxt/schema';
import type { Nitro } from 'nitropack/types';
import { addServerTemplate } from '../vendor/server-template';
import { stringifyForCodeInjection } from '@sentry/core';
import { addNitroCacheInstrumentation } from '@sentry/server-utils/nitro';

/**
 * Prepares the storage config export to be used in the runtime storage instrumentation.
 */
export function addStorageInstrumentation(nuxt: Nuxt, isLegacyNitro: boolean): void {
  const moduleDirResolver = createResolver(import.meta.url);
  const userStorageMounts = Object.keys(nuxt.options.nitro.storage || {});

  // Create a virtual module to pass this data to runtime
  addServerTemplate({
    filename: '#sentry/storage-config.mjs',
    getContents: () => {
      return `export const userStorageMounts = ${stringifyForCodeInjection(userStorageMounts)};`;
    },
  });

  if (isLegacyNitro) {
    addNitroPlugin(moduleDirResolver.resolve('./runtime/plugins/storage-legacy.server'));
  } else {
    addNitroPlugin(moduleDirResolver.resolve('./runtime/plugins/storage.server'));
  }
}

/**
 * Instruments the storage behind Nitro v3's cached functions and handlers.
 */
export function addCacheStorageInstrumentation(nitro: Nitro): void {
  addNitroCacheInstrumentation(nitro, createResolver(import.meta.url).resolve('./runtime/utils/instrumentStorage'));
}
