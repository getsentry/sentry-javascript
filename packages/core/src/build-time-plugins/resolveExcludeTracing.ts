import type { ExcludeTracingOptions } from './buildTimeOptionsBase';

/**
 * Resolves `bundleSizeOptimizations.excludeTracing` into whether tracing is excluded from the client and from the
 * server builds.
 *
 * @internal Only meant for Sentry-internal SDK usage.
 * @hidden
 */
export function resolveExcludeTracing(
  excludeTracing: boolean | ExcludeTracingOptions | undefined,
): Required<ExcludeTracingOptions> {
  if (typeof excludeTracing === 'object' && excludeTracing !== null) {
    return { client: !!excludeTracing.client, server: !!excludeTracing.server };
  }

  return { client: !!excludeTracing, server: !!excludeTracing };
}
