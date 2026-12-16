import type { ServerTunnelOptions } from '@sentry/core';
import { serveTunnelIntegration as nodeServeTunnelIntegration } from '@sentry/node';

/**
 * Lets your server forward the events of a browser SDK set up with `tunnel: true` to Sentry, so ad-blockers can't
 * drop them.
 *
 * On Vercel, the tunnel requests are served by the generated Next.js route instead of being intercepted. By default
 * only envelopes for the server's own DSN are forwarded.
 */
export function serveTunnelIntegration(options: ServerTunnelOptions = {}) {
  const isVercelDeployment = !!process.env.VERCEL && process.env.VERCEL_ENV !== 'development';

  return nodeServeTunnelIntegration({
    ...options,
    // Let the generated Next.js route complete Vercel's invocation lifecycle.
    intercept: options.intercept ?? !isVercelDeployment,
  });
}
