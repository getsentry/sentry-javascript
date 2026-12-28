import { strict as assert } from 'node:assert';
import * as Sentry from '@sentry/node';

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  enableRuntimeChannelInjection: { includeTracingOnly: true, exclude: ['Knex'] },
});

await import('knex');
await import('generic-pool');

assert.deepEqual(globalThis.__SENTRY_ORCHESTRION__.runtime, ['generic-pool']);
