import { GLOBAL_OBJ } from '@sentry/core';

// Matches a stack trace from its first Turbopack runtime frame on, and captures the file name of the runtime.
const RUNTIME_STACK_REGEX = /^.*\/_next\/static\/(?:immutable\/)?chunks\/(turbopack-[^\s:)]+)[^]*/m;

/**
 * Gives the Turbopack runtime the metadata of the modules it evaluated, so that `thirdPartyErrorFilterIntegration` does
 * not count it as third-party code.
 *
 * Turbopack runs no loaders on its own runtime, so `moduleMetadataInjectionLoader` can't tag it like other code. But the
 * runtime is in the stack of every tagged module, because it evaluates them.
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
