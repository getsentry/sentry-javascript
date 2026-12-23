const { withSentryConfig } = require('@sentry/nextjs/config');

module.exports = withSentryConfig(
  { generateBuildId: () => 'sentry-size-fixture' },
  { silent: true, telemetry: false, sourcemaps: { disable: true } },
);
