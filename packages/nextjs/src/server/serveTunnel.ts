import type { ServerTunnelOptions } from '@sentry/core';
import { serveTunnelIntegration as nodeServeTunnelIntegration } from '@sentry/node';

export function serveTunnelIntegration(options: ServerTunnelOptions = {}) {
  const isVercelDeployment = !!process.env.VERCEL && process.env.VERCEL_ENV !== 'development';

  const integration = nodeServeTunnelIntegration({
    ...options,
    // Let the generated Next.js route complete Vercel's invocation lifecycle.
    intercept: options.intercept ?? !isVercelDeployment,
  });
  integration._options = options;

  return integration;
}
