import { GLOBAL_OBJ } from '@sentry/core';

// Matches a stack trace from its first Turbopack runtime frame on, and captures the file name of the runtime.
const RUNTIME_STACK_REGEX = /^.*\/_next\/static\/(?:immutable\/)?chunks\/(turbopack-[^\s:)]+)[^]*/m;

/**
 * Marks the Turbopack runtime as part of the app, so that `thirdPartyErrorFilterIntegration` does not count it as
 * third-party code.
 *
 * The runtime is the file that starts all modules of the app. `moduleMetadataInjectionLoader` tags those modules at build
 * time, but Turbopack does not run loaders on the runtime itself, so we tag it here.
 *
 * Each key of `_sentryModuleMetadata` is the stack trace of a tagged module, and the metadata applies to the top file:
 *
 *     at app-chunk.js        <- tagged by the loader
 *     at turbopack-abc.js    <- the runtime, which started the module
 *
 * Without the frames above the runtime, the same stack trace is a key that tags the runtime.
 */
export function tagTurbopackRuntime(): void {
  const moduleMetadata = GLOBAL_OBJ._sentryModuleMetadata;
  if (!moduleMetadata) {
    return;
  }

  const runtimeMetadata = new Map<string, object>();
  for (const stack of Object.keys(moduleMetadata)) {
    const [runtimeStack, runtime] = stack.match(RUNTIME_STACK_REGEX) || [];
    if (!runtimeStack || !runtime) {
      continue;
    }

    const metadata = runtimeMetadata.get(runtime) || {};
    // Bundled dependencies can come with metadata of their own, so the first module is not always one of the app.
    Object.assign(metadata, moduleMetadata[stack]);

    if (!runtimeMetadata.has(runtime)) {
      runtimeMetadata.set(runtime, metadata);
      moduleMetadata[runtimeStack] = metadata;
    }
  }
}
