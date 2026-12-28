import { createSentryBuildPluginManager } from '@sentry/bundler-plugins/core';
import { createSentryNitroModule } from '@sentry/server-utils/nitro';
import type { SentryNitroModule, SentryNitroOptions } from '@sentry/server-utils/nitro';

export type { SentryNitroModule, SentryNitroOptions };

/**
 * Nitro module that adds Sentry to a Nitro app (`nitro` >=3 <4) on Node.js. It captures the errors of the app and
 * its tasks, adds tracing for requests, storage, databases and other server-side dependencies, and uploads the
 * server source maps. Call `init()` in `sentry.server.config.ts`, which runs before the app's plugins.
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
