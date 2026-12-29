import { builtinModules } from 'node:module';
import license from 'rollup-plugin-license';
import { makeBaseNPMConfig, FLAT_OUTPUT_OPTIONS, makeNPMConfigVariants, plugins } from '@sentry-internal/rollup-utils';

// The orchestrion build-time bundler-plugin chain (`@apm-js-collab/code-transformer-bundler-plugins`
// → `@apm-js-collab/code-transformer` → meriyah/esquery/astring/…) is bundled into this package's
// build instead of installed as runtime dependencies. (The runtime injection chain lives in
// `@sentry/server-runtime-injection`.) Everything here is plain JS, and bundling removes a class of
// downstream breakage:
//
// Tracer/runtime exports-map mismatches: meriyah 6.1's `module-sync`-first exports map is
//    resolved differently by build-time tracers (`@vercel/nft`, nf3, Nitro externals) than by the
//    runtime CJS loader, producing pruned server bundles that crash with `MODULE_NOT_FOUND`
//    (https://github.com/vercel/nft/issues/603, https://github.com/nitrojs/nitro/issues/4456).
//    Bundled, there is no runtime package resolution left to get wrong.
//
// `@apm-js-collab/code-transformer-bundler-plugins` (build-time only) is bundled as well so the
// build-time and runtime transforms always ship the same `code-transformer` version, and so this
// package has no `@apm-js-collab/*` install footprint at all.
//
// The vendored dependencies (see above) are third-party code redistributed inside this package's
// published `build/`, so their licenses require us to carry each one's copyright/permission notice
// (and, for Apache-2.0 deps like `@apm-js-collab/*`, the upstream NOTICE). Rollup strips per-file
// banners, so instead we aggregate them into a single `build/THIRD-PARTY-LICENSES.txt`. The default
// template emits each dependency's license text AND its NOTICE text, which covers the MIT/ISC/BSD
// notice requirement and the Apache-2.0 §4(d) NOTICE requirement. Only bundled (non-external)
// packages are collected — our own `@sentry/*` deps stay external and are excluded. The plugin only
// uses hooks rolldown implements (`renderChunk` / `generateBundle` plus `this.getModuleIds()`), so
// it keeps working unchanged on rolldown.
//
// Both the CJS and ESM build variants run this and bundle the same dependency set, so each writes
// the same file; the last write wins and the content is identical.
const thirdPartyLicensePlugin = license({
  thirdParty: {
    includePrivate: false,
    output: {
      file: 'build/THIRD-PARTY-LICENSES.txt',
    },
  },
});

const configs = makeNPMConfigVariants(
  makeBaseNPMConfig({
    // `src/orchestrion/config/index.ts` and the `src/orchestrion/bundler/*.ts`
    // plugins are loaded via dedicated subpath exports (`.../orchestrion/config`,
    // `.../orchestrion/vite`, etc.) — none are reachable from `src/index.ts`, so
    // we list them as separate entrypoints to guarantee they end up in build/esm
    // and build/cjs.
    entrypoints: {
      index: 'src/index.ts',
      'index.no-diagnostic-channels': 'src/index.no-diagnostic-channels.ts',
      'index.request-handler': 'src/index.request-handler.ts',
      'orchestrion/config/index': 'src/orchestrion/config/index.ts',
      'orchestrion/bundler/vite': 'src/orchestrion/bundler/vite.ts',
      'orchestrion/bundler/rollup': 'src/orchestrion/bundler/rollup.ts',
      'orchestrion/bundler/webpack': 'src/orchestrion/bundler/webpack.ts',
      'orchestrion/bundler/webpack-loader': 'src/orchestrion/bundler/webpack-loader.ts',
      'orchestrion/bundler/load-hook': 'src/orchestrion/bundler/load-hook.ts',
      'orchestrion/bundler/esbuild': 'src/orchestrion/bundler/esbuild.ts',
      'orchestrion/bundler/bun': 'src/orchestrion/bundler/bun.ts',
      'nitro/module': 'src/nitro/module.ts',
      'nitro/vite': 'src/nitro/vite.ts',
      // Not reachable from `src/index.ts`; `nitro/module` injects its absolute path into the Nitro build.
      'integrations/nitro/runtimePlugin': 'src/integrations/nitro/runtimePlugin.ts',
    },
    packageSpecificConfig: {
      plugins: [
        plugins.makeDebugNodeAliasPlugin(),
        plugins.makeEsqueryCjsAliasPlugin(),
        thirdPartyLicensePlugin,
        plugins.makeBuiltinRequireShimPlugin(),
        plugins.makeOmitSourcesContentPlugin(),
      ],
      output: {
        // set exports to 'named' or 'auto' so that rollup doesn't warn
        exports: 'named',
        ...FLAT_OUTPUT_OPTIONS,
        // The vendored dependencies import builtins unprefixed (`import … from 'tty'`), which
        // Deno rejects outright and vite-node (Node 26) misresolves as a relative path. Emit them
        // `node:`-prefixed.
        paths: Object.fromEntries(builtinModules.map(m => [m, `node:${m}`])),
      },
    },
  }),
);

// Cloudflare's Vite plugin injects the observability provider into this integration by filename.
export default configs.map(config =>
  config.output.format === 'esm'
    ? {
        ...config,
        preserveEntrySignatures: 'strict',
        output: {
          ...config.output,
          codeSplitting: {
            groups: [
              // Keep runtime detection separate so orchestrion/config doesn't load the AI integrations.
              { name: 'runtime-detection', test: /[\\/]src[\\/]orchestrion[\\/]detect\.ts$/ },
              // Co-locate the shared cron state and debug flag to keep @sentry/node's ESM startup within
              // the 10-file-per-package budget tested by bundler-tests/tests/startup.test.ts.
              {
                name: 'shared-runtime',
                test: /[\\/]src[\\/](debug-build|utils[\\/]vercelCronMonitoring)\.ts$/,
              },
              // Claim shared dependencies before Mastra so other integrations don't pull in
              // the observability provider that Cloudflare injects into the Mastra chunk.
              {
                name: 'shared-ai',
                test: /[\\/]src[\\/]ai[\\/]/,
                minShareCount: 2,
                entriesAware: true,
              },
              {
                name: 'channels',
                test: /[\\/]src[\\/](tracing-channel|orchestrion[\\/](instrumentation|channels|config[\\/]index))\.ts$/,
              },
              { name: 'mastra', test: /[\\/]integrations[\\/]mastra\.ts$/ },
            ],
          },
          chunkFileNames: chunk =>
            chunk.name === 'mastra' ? 'integrations/mastra.js' : FLAT_OUTPUT_OPTIONS.chunkFileNames,
        },
      }
    : config,
);
