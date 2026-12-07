import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const _vercelAIIntegration = ((options?: unknown) => {
  return {
    name: 'VercelAI',
    _options: options,
  };
}) satisfies IntegrationFn;

/**
 * Shim for the edge build so named imports from `@sentry/nextjs` stay resolvable in
 * edge-compiled instrumentation modules. The real implementation ships in the server build;
 * Vercel AI is not instrumented on the edge runtime.
 */
export const vercelAIIntegration: DefinedIntegration<typeof _vercelAIIntegration> = _vercelAIIntegration;
