import { strict as assert } from 'node:assert';
import * as Sentry from '@sentry/node';

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  integrations: [Sentry.lruMemoizerIntegration()],
});

// Express also captures errors, and LruMemoizer is passed to `init()`, so only generic-pool is not needed.
await import('generic-pool');
await import('lru-memoizer');
await import('express');

const { runtime } = globalThis.__SENTRY_ORCHESTRION__;
assert.equal(runtime.includes('generic-pool'), false);
assert.equal(runtime.includes('lru-memoizer'), true);
assert.equal(runtime.includes('express'), true);
