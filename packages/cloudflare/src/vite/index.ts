// Published ESM-only via the `@sentry/cloudflare/vite` subpath export:
// `@sentry/server-utils/orchestrion/vite` exposes no `require` condition, so a
// CJS entry here would fail at resolution time (ERR_PACKAGE_PATH_NOT_EXPORTED).
// The CJS rollup variant still emits this file, but `package.json` doesn't
// expose it — same setup as `@sentry/server-utils/orchestrion/vite` itself.
import {
  type AutoInstrumentOption,
  resolveAutoInstrument,
  warnOnIgnoredAutoInstrumentOption,
} from '@sentry/bundler-plugins/core';
import {
  createTransformPlugin,
  type TransformPlugin,
  createVoidMiddlewareRule,
} from '@sentry/bundler-plugins/rewriter';
import { sentryOrchestrionPlugin } from '@sentry/server-utils/orchestrion/vite';
import { sentryCloudflareAutoInstrumentPlugin } from './autoInstrument';
import { sentryMastraObservabilityProviderPlugin } from './mastraObservability';
import type { WorkerOption } from './workerOption';

export type { WorkerOption };

/**
 * Options for {@link sentryCloudflareVitePlugin}.
 */
export interface SentryCloudflareVitePluginOptions {
  /**
   * Path to the wrangler config, relative to the Vite root (or absolute).
   * Set this when your config doesn't use a default name — e.g. when you
   * pass `configPath: './wrangler.agent.jsonc'` to `@cloudflare/vite-plugin`,
   * which the Sentry plugin cannot see. When set, only this file is read
   * (no default-name probing), and a warning is emitted if it is missing or
   * unparseable.
   *
   * @default undefined (reads `cloudflare.config.ts` at the Vite root, otherwise probes `wrangler.json`,
   * `wrangler.jsonc`, `wrangler.toml` there)
   */
  wranglerConfigPath?: string;
  /**
   * Describes the Worker for auto-instrumentation when no config file does, for example when
   * Alchemy builds the Worker and deploys it through the Cloudflare API. When set, the plugin
   * reads no `cloudflare.config.ts` or wrangler config.
   *
   * @example
   * ```ts
   * sentryCloudflareVitePlugin({
   *   worker: { main: 'src/worker.ts', durableObjects: { COUNTER: 'Counter' } },
   * });
   * ```
   */
  worker?: WorkerOption;
  /**
   * Build-time automatic instrumentation of supported dependencies (e.g.
   * database clients like `mysql`) so the Sentry Cloudflare SDK can trace them
   * without monkey-patching, which wouldn't work in workerd anyway.
   *
   * When enabled, the plugin injects `diagnostics_channel.tracingChannel` calls
   * into the bundled packages and, next to each, a snippet that registers the
   * matching Sentry channel-subscriber factory on the global marker, which the
   * SDK picks up in `Sentry.withSentry()`. Both `vite build` and `vite dev` are
   * instrumented. Set to `false` to opt out.
   *
   * @default true
   */
  buildTimeInstrumentation?: boolean;
  /**
   * Automatic instrumentation of your Worker code at build time, by target.
   *
   * - `worker`: wraps your Worker at build time so you don't have to edit
   *   your entry: the plugin reads your `cloudflare.config.ts`, wrangler
   *   config or `worker` option, wraps the default export with `Sentry.withSentry()` (sourcing
   *   options from a co-located `instrument.*` file, falling back to env),
   *   and wraps any configured Durable Object class with
   *   `instrumentDurableObjectWithSentry`. Both `vite build` and `vite dev`
   *   are instrumented. Already-wrapped entries are left alone, so this is
   *   safe alongside manual instrumentation.
   *   A native Void app needs no wrangler config: the plugin wraps the
   *   Worker entry that Void generates and reads the options from an
   *   `instrument.server.*` file in the Vite root.
   *
   * Set to `false` to turn off all targets, or pass an object to turn single
   * targets on or off. The targets that the object does not name stay on.
   *
   * The `worker` target also adds the bindings that resolve to the wrapped classes (this worker's
   * own Durable Objects and self service bindings) to `rpcTracePropagationBindings`, and turns on
   * RPC trace propagation for calls to the wrapped Durable Objects through `ctx.exports`. Bindings
   * to other workers stay opt-in, their receivers may not run Sentry.
   *
   * The `worker` target also sets the `name` of your config as the default `serverName` and the
   * compatibility date as the runtime version, also for handlers you wrap yourself.
   *
   * @default true
   */
  autoInstrument?: AutoInstrumentOption<{ worker: boolean }>;
  /**
   * Wraps your Worker at build time. Set to `false` to opt out.
   *
   * @default true
   *
   * @deprecated Use `autoInstrument` instead, e.g. `autoInstrument: { worker: false }`.
   */
  autoInstrumentation?: boolean;
}

/**
 * Sentry Vite plugin for Cloudflare Workers.
 *
 * Add this plugin to your Vite configuration to enable additional Sentry
 * instrumentation for Cloudflare Workers built with Vite.
 *
 * By default, the plugin
 * - build-time instruments supported dependencies (such as database clients) so
 *   they are traced without changing your application code — opt out with
 *   `buildTimeInstrumentation: false`, and
 * - wraps your Worker entry (and any Durable Object, Workflow or
 *   WorkerEntrypoint class in your `cloudflare.config.ts`, wrangler config or `worker` option) with the matching Sentry
 *   helper — opt out with `autoInstrument: false` and call
 *   `Sentry.withSentry()` yourself. WorkerEntrypoint classes that another Vite
 *   plugin adds to the Worker's exports, such as the Workers Cache entrypoints
 *   of vinext, are wrapped as well.
 *
 * @example
 * ```ts
 * // vite.config.ts
 * import { cloudflare } from '@cloudflare/vite-plugin';
 * import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
 * import { defineConfig } from 'vite';
 *
 * export default defineConfig({
 *   plugins: [cloudflare(), sentryCloudflareVitePlugin()],
 * });
 * ```
 */
export function sentryCloudflareVitePlugin(options: SentryCloudflareVitePluginOptions = {}): Array<{ name: string }> {
  // TODO(v12): remove the deprecated option
  // oxlint-disable-next-line typescript/no-deprecated
  if (options.autoInstrument !== undefined && options.autoInstrumentation !== undefined) {
    warnOnIgnoredAutoInstrumentOption('autoInstrumentation', 'autoInstrument.worker');
  }
  const autoInstrument =
    options.autoInstrument === undefined
      ? // oxlint-disable-next-line typescript/no-deprecated
        { worker: options.autoInstrumentation ?? true }
      : resolveAutoInstrument(options.autoInstrument, { worker: true });

  return [
    sentryOrchestrionPlugin({
      buildTimeInstrumentation: options.buildTimeInstrumentation,
      // Route the injected `tracingChannel` imports through the workerd-safe façade so a
      // dependency wrapped at module scope (`const app = new Hono()`) doesn't throw on workerd.
      dcModule: '@sentry/cloudflare/orchestrion-diagnostics-channel',
      transformOptimizedDeps: true,
      // `flueIntegration` needs Flue's own `instrument()`, which a bundled worker can't resolve.
      selfProvidedModules: ['@flue/runtime'],
    }),
    sentryMastraObservabilityProviderPlugin(),
    createTransformPlugin('vite', [createVoidMiddlewareRule('@sentry/cloudflare')]) as TransformPlugin,
    ...(autoInstrument.worker
      ? [
          sentryCloudflareAutoInstrumentPlugin({
            wranglerConfigPath: options.wranglerConfigPath,
            worker: options.worker,
          }),
        ]
      : []),
  ];
}
