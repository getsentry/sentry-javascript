import { strict as assert } from 'node:assert';
import * as Sentry from '@sentry/node';

const warnings = [];
// eslint-disable-next-line no-console
console.warn = message => warnings.push(message);

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  tracesSampleRate: 1.0,
  integrations: defaults => defaults.filter(integration => integration.name !== 'Knex'),
  enableRuntimeChannelInjection: { exclude: ['Knex', 'NotAnIntegration'] },
});

await import('knex');
await import('generic-pool');

assert.deepEqual(globalThis.__SENTRY_ORCHESTRION__.runtime, ['generic-pool']);

assert.equal(warnings.length, 1);
assert.match(warnings[0], /Unknown integration names .*: NotAnIntegration\./);

Sentry.addIntegration(Sentry.knexIntegration());

assert.equal(warnings.length, 2);
assert.match(warnings[1], /added too late, .*: Knex\./);
