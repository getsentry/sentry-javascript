import codeTransformer from '@apm-js-collab/code-transformer-bundler-plugins/esbuild';
import type { Plugin } from 'esbuild';

export type { Plugin as EsbuildPlugin } from 'esbuild';
import { escapeStringForRegex } from '@sentry/core';
import { instrumentedModuleNames } from '../config';
import type { PluginOptions } from './options';
import { externalEntryMatchesModule, externalizedModulesWarning, orchestrionTransformOptions } from './options';
import { resolveOrchestrionRuntimeRequest, SNIPPET_IMPORT_SPECIFIER_FILTER } from './resolve';

export type EsbuildPluginOptions = PluginOptions & {
  /**
   * Absolute paths that replace `@sentry/server-utils` in the injected code, for SDKs that ship it as part of
   * their own build. The injected code has to load the same copy as the SDK.
   */
  runtimeEntry?: { import: string; require: string };
};

// esbuild `external` entries may contain `*` wildcards.
function matchesEsbuildExternal(entry: string, moduleName: string): boolean {
  if (entry.includes('*')) {
    return new RegExp(`^${entry.split('*').map(escapeStringForRegex).join('.*')}$`).test(moduleName);
  }
  return externalEntryMatchesModule(entry, moduleName);
}

/**
 * esbuild plugin that runs the orchestrion code transform on the bundled output.
 *
 * Use when bundling a Node app with esbuild. For unbundled Node processes use the
 * runtime hook instead (`node --import @sentry/node/orchestrion app.js`).
 *
 * Instrumented packages marked as `external` never pass through the code
 * transform, so a build warning is emitted for them.
 *
 * @example
 * ```ts
 * // build.mjs
 * import { sentryOrchestrionPlugin } from '@sentry/server-utils/orchestrion/esbuild';
 * await esbuild.build({ plugins: [sentryOrchestrionPlugin()] });
 * ```
 */
export function sentryOrchestrionPlugin(options: EsbuildPluginOptions = {}): Plugin {
  if (options.buildTimeInstrumentation === false) {
    // Inert plugin — no code transform, so no instrumentation lands in the bundle.
    return { name: 'sentry-orchestrion-disabled', setup: () => undefined };
  }

  const plugin = codeTransformer(orchestrionTransformOptions(options));
  const moduleNames = instrumentedModuleNames(options.instrumentations);
  const setup = plugin.setup;

  return {
    ...plugin,
    setup(build): ReturnType<typeof setup> {
      const external = build.initialOptions.external || [];
      const externalizedModules = moduleNames.filter(name =>
        external.some(entry => matchesEsbuildExternal(entry, name)),
      );
      if (externalizedModules.length > 0) {
        build.onStart(() => ({ warnings: [{ text: externalizedModulesWarning(externalizedModules) }] }));
      }

      // The module-injected snippet imports `@sentry/server-utils` from INSIDE
      // transformed `node_modules` files. Under isolated installs (pnpm) that
      // bare specifier doesn't resolve from an instrumented package's location,
      // so try esbuild's own resolution first (the `pluginData` marker stops the
      // recursion back into this callback) and fall back to this package's own
      // resolution.
      build.onResolve({ filter: SNIPPET_IMPORT_SPECIFIER_FILTER }, async args => {
        if (options.runtimeEntry) {
          return { path: options.runtimeEntry[args.kind === 'require-call' ? 'require' : 'import'] };
        }
        if (args.pluginData === 'sentry-orchestrion-resolving') {
          return null;
        }
        const result = await build.resolve(args.path, {
          resolveDir: args.resolveDir,
          importer: args.importer,
          kind: args.kind,
          pluginData: 'sentry-orchestrion-resolving',
        });
        if (result.errors.length === 0) {
          return result;
        }
        const fallback = resolveOrchestrionRuntimeRequest(args.path);
        return fallback ? { path: fallback, errors: [] } : null;
      });

      return setup(build);
    },
  };
}
