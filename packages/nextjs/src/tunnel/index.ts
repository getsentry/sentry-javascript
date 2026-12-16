import { handleTunnelRequest } from '@sentry/core';

export interface CreateSentryTunnelRouteOptions {
  /**
   * DSNs whose envelopes the route forwards, in addition to the DSN of the server SDK. It rejects envelopes for other
   * DSNs with a 403. Defaults to the DSNs `serveTunnelIntegration` allows.
   */
  allowedDsns?: string[];
}

type TunnelRouteHandler = (request: Request) => Promise<Response>;

/**
 * Creates a route handler for the `tunnelRoute`, like `POST`, but with your own DSN allowlist.
 *
 * In most cases, use `export { POST } from '@sentry/nextjs/tunnel'` instead. Use this function only if the route must
 * accept DSNs other than the one of the server SDK, for example a different browser DSN.
 *
 * @example
 * ```ts
 * // app/sentry-tunnel/route.ts
 * import { createSentryTunnelRoute } from '@sentry/nextjs/tunnel';
 *
 * export const { POST } = createSentryTunnelRoute({
 *   allowedDsns: ['https://public@o0.ingest.sentry.io/0'],
 * });
 * ```
 *
 * @deprecated Set `tunnel: true` in the browser `Sentry.init` and add `serveTunnelIntegration({ allowedDsns })` to the
 * server `Sentry.init` instead.
 */
export function createSentryTunnelRoute(options: CreateSentryTunnelRouteOptions = {}): { POST: TunnelRouteHandler } {
  const allowedDsns = options.allowedDsns?.length ? options.allowedDsns.map(dsn => dsn.trim()) : undefined;

  return {
    POST: request => handleTunnelRequest(request, { allowedDsns }),
  };
}

/**
 * Route handler of the managed tunnel on Vercel, which `withSentryConfig` writes to `app/sentry-tunnel/route.js` in
 * Vercel builds. It forwards Sentry envelopes to Sentry, but not the request headers (such as cookies).
 *
 * It accepts envelopes for the DSN of the server SDK, and the DSNs `serveTunnelIntegration` allows. Your own
 * `app/sentry-tunnel/route.ts` with it is used instead of the generated one.
 *
 * Don't add this file to an app that only uses the Pages Router: with an `app` directory, Next.js no longer serves your
 * `pages/404`. There, `withSentryConfig` writes an API route to `pages/api/sentry-tunnel.js` instead.
 *
 * @example
 * ```ts
 * // app/sentry-tunnel/route.ts
 * export { POST } from '@sentry/nextjs/tunnel';
 * ```
 */
export const POST: TunnelRouteHandler = request => handleTunnelRequest(request);
