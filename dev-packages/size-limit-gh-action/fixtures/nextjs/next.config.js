const { withSentryConfig } = require('@sentry/nextjs/config');

module.exports = withSentryConfig(
  { generateBuildId: () => 'sentry-size-fixture' },
  {
    silent: true,
    telemetry: false,
    sourcemaps: { disable: true },
    bundleSizeOptimizations: { excludeTracing: process.env.SENTRY_SIZE_EXCLUDE_TRACING === '1' },
  },
);
