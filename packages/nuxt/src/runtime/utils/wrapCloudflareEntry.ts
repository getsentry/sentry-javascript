import type { ExportedHandler } from '@cloudflare/workers-types';
import type { CloudflareOptions } from '@sentry/cloudflare';
import {
  wrapNitroCloudflareEntryWithSentry as wrapEntry,
  wrapNitroDurableObjectWithSentry as wrapDurableObject,
} from '@sentry/cloudflare/nitro-entry';
import { _INTERNAL_captureOptionsSetByUser, applySdkMetadata } from '@sentry/core';
import { getBuildAssetRequestFilters } from './buildAssetRequestFilters';
import { withNuxtTracingChannelIntegration } from './nuxtTracingChannelIntegration';

type OptionsCallback = (env: unknown) => CloudflareOptions;
type NitroDurableObjectClass = Parameters<typeof wrapDurableObject>[1];

/**
 * Wraps the default export of the Nitro Worker entry with `withSentry` and the options of the Nuxt SDK.
 * `buildAssetsPath` is `app.baseURL` + `app.buildAssetsDir`, the path of the build output that the SDK ignores.
 */
export function wrapNitroCloudflareEntryWithSentry<Handler extends ExportedHandler>(
  optionsCallback: OptionsCallback,
  handler: Handler,
  buildAssetsPath?: string,
): Handler {
  const optionsCallbackWithMetadata = withNuxtSdkOptions(optionsCallback);
  // Nitro sends a request for a build file that the Cloudflare assets do not have to `env.ASSETS` before the Nitro app
  // runs, but `withSentry` sees the request.
  return wrapEntry(env => {
    const options = optionsCallbackWithMetadata(env);
    return {
      ...options,
      ignoreSpans: [...(options.ignoreSpans || []), ...getBuildAssetRequestFilters(buildAssetsPath)],
    };
  }, handler);
}

/** Wraps the Durable Object class of the Nitro Worker entry with the options of the Nuxt SDK. */
export function wrapNitroDurableObjectWithSentry(
  optionsCallback: OptionsCallback,
  NitroDurableObject: NitroDurableObjectClass,
): NitroDurableObjectClass {
  return wrapDurableObject(withNuxtSdkOptions(optionsCallback), NitroDurableObject);
}

function withNuxtSdkOptions(optionsCallback: OptionsCallback): OptionsCallback {
  return env => {
    const userOptions = _INTERNAL_captureOptionsSetByUser({ ...optionsCallback(env) });
    const options = { ...userOptions, integrations: withNuxtTracingChannelIntegration(userOptions.integrations) };
    applySdkMetadata(options, 'nuxt', ['nuxt', 'cloudflare']);
    return options;
  };
}
