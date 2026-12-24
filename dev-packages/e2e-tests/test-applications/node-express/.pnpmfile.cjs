// npm gives `@sentry/opentelemetry` the app's copy of `@opentelemetry/api`, which can be older than the copy of
// `@sentry/node`. pnpm always gives both packages the same copy, so this creates the mismatch.
function readPackage(pkg) {
  if (process.env.E2E_TEST_OTEL_API_MISMATCH === 'true' && pkg.name === '@sentry/opentelemetry') {
    delete pkg.peerDependencies['@opentelemetry/api'];
    pkg.dependencies = { ...pkg.dependencies, '@opentelemetry/api': '1.9.0' };
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };
