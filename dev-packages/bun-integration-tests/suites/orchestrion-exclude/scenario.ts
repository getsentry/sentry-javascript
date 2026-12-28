import * as Sentry from '@sentry/bun';

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  tracesSampleRate: 1.0,
  enableRuntimeChannelInjection: { exclude: ['Postgres'] },
});

void (async () => {
  // @ts-ignore -- `mysql` ships no type declarations; only needed at runtime.
  const { default: mysql } = await import('mysql');
  // `mysql` loads its instrumented file here, not at import.
  mysql.createConnection({});
  await import('pg');

  const marker = (globalThis as { __SENTRY_ORCHESTRION__?: { runtime?: string[] } }).__SENTRY_ORCHESTRION__;
  // eslint-disable-next-line no-console
  console.log(`SCENARIO runtime=${JSON.stringify([...new Set(marker?.runtime)].sort())}`);
  process.exit(0);
})();
