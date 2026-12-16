/**
 * The Sentry Vite plugin, for apps that run on Bun. In a Nitro app (`nitro/vite`), it also sets up Sentry on the
 * Nitro server, which then imports `sentry.server.config.ts` with `init()` from `@sentry/bun`.
 *
 * @example
 * ```ts
 * // vite.config.ts
 * import { sentryVitePlugin } from '@sentry/bun/vite';
 * import { nitro } from 'nitro/vite';
 * export default { plugins: [nitro({ preset: 'bun' }), sentryVitePlugin({ org: '…', project: '…' })] };
 * ```
 *
 * @module
 */
export { sentryVitePlugin } from '@sentry/node/vite';
export type { SentryVitePluginOptions } from '@sentry/node/vite';
