// Bundled entrypoint, run directly with `node` (no `--import` runtime hook). `Sentry.init` runs
// first so the instrumentation's channel subscriber is ready, then the workload is imported and run.
// Same as `entry.mjs`, but with the SDK imported from `@sentry/aws-serverless`, which is how a Lambda
// project that bundles with esbuild (CDK, SAM, Serverless Framework) would use it.
import { writeFileSync } from 'node:fs';
import * as Sentry from '@sentry/aws-serverless';

async function main() {
  Sentry.init({
    dsn: 'https://public@dsn.ingest.sentry.io/1337',
    tracesSampleRate: 1,
    // `@sentry/aws-serverless` leaves the performance integrations out by default, so the ones
    // that subscribe to the graphql and koa channels have to be added for the spans to show up.
    integrations: [Sentry.graphqlIntegration(), Sentry.koaIntegration()],
    // Isolate the build-time path: with the runtime hook off, the bundler plugin is the only possible
    // injector, so a `plain` (no-plugin) build is a true negative.
    enableRuntimeChannelInjection: false,
    // Hermetic — never hit the network.
    transport: () => ({ send: () => Promise.resolve({}), flush: () => Promise.resolve(true) }),
  });

  const spans = [];
  Sentry.getClient()?.on('spanEnd', span => {
    const json = Sentry.spanToJSON(span);
    spans.push({ name: json.name, origin: json.attributes?.['sentry.origin'] });
  });

  const { runWorkload } = await import('./app.mjs');

  let result;
  await Sentry.startSpan({ name: 'workload' }, async () => {
    result = await runWorkload();
  });

  await Sentry.flush(2000);

  const resultFile = process.env.SENTRY_E2E_RESULT_FILE;
  if (!resultFile) {
    throw new Error('SENTRY_E2E_RESULT_FILE is required (assertBundlerInstrumentation sets it).');
  }
  writeFileSync(resultFile, JSON.stringify({ result, spans }));
  process.exit(0);
}

void main();
