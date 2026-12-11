/**
 * Replaces the `__SENTRY_TRACING__` flag in the SDK's build output with `false`.
 *
 * Turbopack's `compiler.define` applies to every runtime and Next.js has no define for the client only, so excluding
 * tracing only from the client goes through this loader.
 */
export default function excludeTracingLoader(source: string): string {
  return source.replace(/\b__SENTRY_TRACING__\b/g, 'false');
}
