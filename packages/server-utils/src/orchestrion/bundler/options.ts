import type { ChannelInjectionOptions } from '@sentry/core';
import { consoleSandbox } from '@sentry/core';
import { getExcludedModuleNames, INSTRUMENTED_INTEGRATIONS, SENTRY_INSTRUMENTATIONS } from '../config';
import { moduleInjectedTransforms, ORCHESTRION_BUNDLER_MARKER_BANNER } from './moduleInjectedTransform';
import type { CodeTransformerPluginOptions, InstrumentationConfig, CustomTransform } from '../apmTypes';

export { ORCHESTRION_BUNDLER_MARKER_BANNER };

export type PluginOptions = {
  /**
   * Additional instrumentations to include with the default instrumentation.
   */
  instrumentations?: InstrumentationConfig[];
  /**
   * Automatic instrumentation of server-side dependencies at build time.
   *
   * Set to `false` to make the plugin inert, so no instrumentation code is injected. Set `exclude` to integration
   * names to leave out only their packages.
   *
   * @default true
   */
  buildTimeInstrumentation?: boolean | ChannelInjectionOptions;
  /**
   * Custom transforms that can be applied using the `transform` option in each
   * `InstrumentationConfig`.
   *
   * Only applied by the vite/rollup/esbuild/webpack plugins. Turbopack
   * serializes loader options as JSON, so functions can't reach its loader;
   * there, only the built-in Sentry transforms (baked into the loader module)
   * run.
   */
  customTransforms?: Record<string, CustomTransform>;
  /**
   * Module specifier the transformed code imports its `tracingChannel` from, in
   * place of `node:diagnostics_channel`. The Cloudflare build points this at a
   * workerd-safe façade so channels wrapped at module scope don't throw. This is
   * global — `code-transformer` ignores per-config `dcModule` (the matcher's value
   * overwrites it) — but the façade delegates transparently in a request, so
   * routing every channel through it is harmless.
   */
  dcModule?: string;
  /**
   * When `true`, the Vite plugin also runs the transform in the dependency optimizer of server environments in
   * `vite dev`. Needed for `@cloudflare/vite-plugin`, which pre-bundles the dependencies of a Worker there.
   *
   * @default false
   */
  transformOptimizedDeps?: boolean;
  /**
   * Packages that publish their own namespace on `providedModules`, for integrations that register
   * with a package instead of patching it. Opt-in, as apps that register it themselves would clash.
   * Only for packages with a single ESM entry file, matched by a string `filePath`.
   */
  selfProvidedModules?: string[];
};

/**
 * Whether an "external" config entry covers an instrumented module: an exact
 * package name (`'mysql'`) or a subpath (`'mysql/lib/...'`) — the transform may
 * target exactly the file a subpath entry externalizes. Mirrors the matching in
 * `withoutInstrumentedExternals`.
 */
export function externalEntryMatchesModule(entry: string, moduleName: string): boolean {
  return entry === moduleName || entry.startsWith(`${moduleName}/`);
}

/**
 * Warning emitted when a bundler config externalizes packages that orchestrion
 * needs to transform. An externalized dependency is resolved from
 * `node_modules` at runtime and never passes through the code transform, so
 * its diagnostics_channel calls are silently never injected.
 */
export function externalizedModulesWarning(externalizedModules: string[]): string {
  return (
    `The following packages are marked as external in your bundler configuration but need to be bundled for Sentry ` +
    `instrumentation to work: ${externalizedModules.join(', ')}. Remove them from your bundler's "external" ` +
    `configuration, or use the Sentry Node SDK's runtime instrumentation instead.`
  );
}

let warnedUnknownNames = false;

/** The Sentry instrumentations to apply at build time, without the packages of excluded integrations. */
export function getBuildTimeInstrumentations(
  buildTimeInstrumentation: PluginOptions['buildTimeInstrumentation'],
): InstrumentationConfig[] {
  const exclude: string[] = (typeof buildTimeInstrumentation === 'object' && buildTimeInstrumentation.exclude) || [];
  const unknown = exclude.filter(name => !INSTRUMENTED_INTEGRATIONS.some(integration => integration.name === name));
  if (unknown.length && !warnedUnknownNames) {
    // One build can create many plugin instances.
    warnedUnknownNames = true;
    consoleSandbox(() => {
      // oxlint-disable-next-line no-console -- build-time output
      console.warn(
        `[Sentry] Unknown integration names in \`buildTimeInstrumentation.exclude\`: ${unknown.join(', ')}. ` +
          `Known names: ${INSTRUMENTED_INTEGRATIONS.map(({ name }) => name).join(', ')}.`,
      );
    });
  }

  const excludedModules = getExcludedModuleNames(buildTimeInstrumentation);
  return SENTRY_INSTRUMENTATIONS.filter(({ module }) => !excludedModules.includes(module.name));
}

/**
 * The `@apm-js-collab/code-transformer-bundler-plugins` options shared by every
 * orchestrion bundler plugin. This is the single assembly point for the plugin
 * options, so a new field added here reaches every bundler at once.
 *
 * The module-injected `tracingChannelImport` override is always on: it is how
 * every transformed module announces itself (and its channel-subscriber
 * factory) at evaluation time, on every bundler. It is spread last so a user
 * transform can't clobber it.
 *
 * `injectDiagnostics` returns the marker banner the upstream transformer prepends
 * to the output. Bun opts out (`{ injectDiagnostics: false }`) because it injects
 * the same banner via its native `banner` build config instead — see `bun.ts`.
 */
export function orchestrionTransformOptions(
  options: PluginOptions,
  { injectDiagnostics = true }: { injectDiagnostics?: boolean } = {},
): CodeTransformerPluginOptions {
  return {
    instrumentations: [
      ...getBuildTimeInstrumentations(options.buildTimeInstrumentation),
      ...(options.instrumentations || []),
    ],
    customTransforms: {
      ...options.customTransforms,
      ...moduleInjectedTransforms(undefined, { selfProvidedModules: options.selfProvidedModules }),
    },
    ...(options.dcModule && { dcModule: options.dcModule }),
    ...(injectDiagnostics && { injectDiagnostics: () => ORCHESTRION_BUNDLER_MARKER_BANNER }),
  };
}
