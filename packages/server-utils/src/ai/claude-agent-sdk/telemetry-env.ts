import { envToBool, isObjectLike } from '@sentry/core';
import type { ClaudeQueryOptions } from './types';

/**
 * Whether the app already sends Claude Code's own OpenTelemetry spans to Sentry. They describe the same run, so our
 * spans would count its tokens twice.
 */
export function sendsClaudeTelemetryToSentry(options: ClaudeQueryOptions | undefined): boolean {
  // `options.env` replaces the environment of the CLI instead of extending it. The one in `options.settings` extends it.
  const env = {
    ...(options?.env ?? process.env),
    ...(isObjectLike(options?.settings) ? options.settings.env : undefined),
  };
  const endpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT;

  return (
    envToBool(env.CLAUDE_CODE_ENABLE_TELEMETRY) &&
    // Without this, Claude Code sends metrics and logs but no spans.
    envToBool(env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA) &&
    !!env.OTEL_TRACES_EXPORTER?.includes('otlp') &&
    !!endpoint?.includes('/integration/otlp')
  );
}
