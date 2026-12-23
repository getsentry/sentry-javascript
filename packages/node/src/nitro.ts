import { createSentryBuildPluginManager } from '@sentry/bundler-plugins/core';
import { createSentryNitroModule } from '@sentry/server-utils/nitro';
import type { SentryNitroModule, SentryNitroOptions } from '@sentry/server-utils/nitro';

export type { SentryNitroModule, SentryNitroOptions };

/**
 * Nitro module that sets up Sentry for a Nitro app on Node.js. It imports `sentry.server.config.ts` before the
 * app's other plugins, captures the errors of the app and its tasks, turns on Nitro's tracing channels, adds
 * the build-time instrumentation of server-side dependencies, and uploads the server source maps.
 *
 * Use it in apps built with the Nitro CLI (`nitro build`). In apps built with Vite (`nitro/vite`), use
 * `sentryVitePlugin` from `@sentry/node/vite` instead.
 *
 * @example
 * ```ts
 * // nitro.config.ts
 * import { sentryNitro } from '@sentry/node/nitro';
 * export default defineNitroConfig({ modules: [sentryNitro({ org: '__ORG__', project: '__PROJECT__' })] });
 *
 * // sentry.server.config.ts
 * import * as Sentry from '@sentry/node';
 * Sentry.init({ dsn: '__DSN__', tracesSampleRate: 1 });
 * ```
 */
export function sentryNitro(options: SentryNitroOptions = {}): SentryNitroModule {
  return createSentryNitroModule(options, {
    createBuildPluginManager: createSentryBuildPluginManager,
    vitePluginEntry: '@sentry/node/vite',
  });
}
