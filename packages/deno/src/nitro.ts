import { createSentryBuildPluginManager } from '@sentry/bundler-plugins/core';
import { createSentryNitroModule } from '@sentry/server-utils/nitro';
import type { SentryNitroModule, SentryNitroOptions } from '@sentry/server-utils/nitro';

export type { SentryNitroModule, SentryNitroOptions };

/**
 * Nitro module that sets up Sentry for a Nitro app on Deno (v2.9 and above). It imports `sentry.server.config.ts`
 * before the app's other plugins, captures the errors of the app and its tasks, turns on Nitro's tracing channels,
 * adds the build-time instrumentation of server-side dependencies, and uploads the server source maps.
 *
 * Use it in apps built with the Nitro CLI (`nitro build`). In apps built with Vite (`nitro/vite`), use
 * `sentryVitePlugin` from `@sentry/deno/vite` instead.
 *
 * `nitro dev` runs the server on Node by default, where Sentry stays off. To use Sentry in development, set
 * `devServer: { runner: 'deno-process' }` in your Nitro config.
 *
 * @example
 * ```ts
 * // nitro.config.ts
 * import { sentryNitro } from '@sentry/deno/nitro';
 * export default defineNitroConfig({ preset: 'deno_server', modules: [sentryNitro({ org: '__ORG__', project: '__PROJECT__' })] });
 *
 * // sentry.server.config.ts
 * import * as Sentry from '@sentry/deno';
 * Sentry.init({ dsn: '__DSN__', tracesSampleRate: 1 });
 * ```
 */
export function sentryNitro(options: SentryNitroOptions = {}): SentryNitroModule {
  return createSentryNitroModule(options, {
    createBuildPluginManager: createSentryBuildPluginManager,
    vitePluginEntry: '@sentry/deno/vite',
    runtime: 'deno',
  });
}
