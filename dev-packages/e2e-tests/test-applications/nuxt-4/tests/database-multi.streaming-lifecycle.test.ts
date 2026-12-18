import { createRequestTrace } from './request-trace';
import { expect, test } from '@playwright/test';
import { collectStreamedSpans, getSpanOp } from '@sentry-internal/test-utils';
import type { SerializedStreamedSpan } from '@sentry-internal/test-utils';
import { isViteServer, NITRO_ONLY } from './isViteServer';
import { DB_ORIGIN, DB_SYSTEM_NAME, RUNTIME } from './runtime';

test.skip(isViteServer, NITRO_ONLY);

/**
 * On Cloudflare, the spans of one request can arrive in more than one envelope and in any order, so each test names
 * the db spans that it waits for.
 */
async function collectDbSpans(
  traceId: string,
  hasSpansUnderTest: (dbSpans: SerializedStreamedSpan[]) => boolean,
): Promise<SerializedStreamedSpan[]> {
  const spans = await collectStreamedSpans(
    'nuxt-4',
    spansOfTrace =>
      spansOfTrace.some(
        span =>
          span.is_segment && span.trace_id === traceId && span.attributes['url.path']?.value === '/api/db-multi-test',
      ) && hasSpansUnderTest(spansOfTrace.filter(span => getSpanOp(span) === 'db.query')),
  );

  return spans.filter(span => getSpanOp(span) === 'db.query');
}

const hasSpanNames =
  (...names: string[]) =>
  (dbSpans: SerializedStreamedSpan[]) =>
    names.every(name => dbSpans.some(span => span.name === name));

test.describe('multiple database instances', () => {
  test('instruments default database instance', async ({ request }) => {
    const { traceId, headers } = createRequestTrace();
    const dbSpansPromise = collectDbSpans(traceId, hasSpanNames('SELECT default_table'));

    await request.get('/api/db-multi-test?method=default-db', { headers });

    const dbSpans = await dbSpansPromise;
    expect(dbSpans.length).toBeGreaterThan(0);

    const selectSpan = dbSpans.find(span => span.name === 'SELECT default_table');
    expect(selectSpan).toBeDefined();
    expect(selectSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT default_table' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM default_table WHERE id = ?' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      ...(RUNTIME !== 'cloudflare' && { 'db.namespace': { type: 'string', value: 'db.sqlite' } }),
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('instruments named database instance (users)', async ({ request }) => {
    const { traceId, headers } = createRequestTrace();
    const dbSpansPromise = collectDbSpans(traceId, hasSpanNames('SELECT user_profiles'));

    await request.get('/api/db-multi-test?method=users-db', { headers });

    const dbSpans = await dbSpansPromise;
    expect(dbSpans.length).toBeGreaterThan(0);

    const selectSpan = dbSpans.find(span => span.name === 'SELECT user_profiles');
    expect(selectSpan).toBeDefined();
    expect(selectSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT user_profiles' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM user_profiles WHERE id = ?' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      ...(RUNTIME !== 'cloudflare' && { 'db.namespace': { type: 'string', value: 'users_db.sqlite' } }),
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('instruments named database instance (analytics)', async ({ request }) => {
    const { traceId, headers } = createRequestTrace();
    const dbSpansPromise = collectDbSpans(traceId, hasSpanNames('SELECT events'));

    await request.get('/api/db-multi-test?method=analytics-db', { headers });

    const dbSpans = await dbSpansPromise;
    expect(dbSpans.length).toBeGreaterThan(0);

    const selectSpan = dbSpans.find(span => span.name === 'SELECT events');
    expect(selectSpan).toBeDefined();
    expect(selectSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT events' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM events WHERE id = ?' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      ...(RUNTIME !== 'cloudflare' && { 'db.namespace': { type: 'string', value: 'analytics_db.sqlite' } }),
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('instruments multiple database instances in single request', async ({ request }) => {
    const { traceId, headers } = createRequestTrace();
    const dbSpansPromise = collectDbSpans(
      traceId,
      hasSpanNames('SELECT sessions', 'SELECT accounts', 'SELECT metrics'),
    );

    await request.get('/api/db-multi-test?method=multiple-dbs', { headers });

    const dbSpans = await dbSpansPromise;
    expect(dbSpans.length).toBeGreaterThan(0);

    const sessionSpan = dbSpans.find(span => span.name === 'SELECT sessions');
    const accountSpan = dbSpans.find(span => span.name === 'SELECT accounts');
    const metricSpan = dbSpans.find(span => span.name === 'SELECT metrics');

    // Each instance keeps its own namespace, while the span name stays low cardinality
    expect(sessionSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT sessions' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM sessions WHERE id = ?' },
      ...(RUNTIME !== 'cloudflare' && { 'db.namespace': { type: 'string', value: 'db.sqlite' } }),
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
    expect(accountSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT accounts' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM accounts WHERE id = ?' },
      ...(RUNTIME !== 'cloudflare' && { 'db.namespace': { type: 'string', value: 'users_db.sqlite' } }),
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
    expect(metricSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT metrics' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM metrics WHERE id = ?' },
      ...(RUNTIME !== 'cloudflare' && { 'db.namespace': { type: 'string', value: 'analytics_db.sqlite' } }),
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });

    // All spans belong to the same trace as the request's root span
    const traceIds = new Set(dbSpans.map(span => span.trace_id));
    expect(traceIds.size).toBe(1);
  });

  test('instruments SQL template tag across multiple databases', async ({ request }) => {
    const { traceId, headers } = createRequestTrace();
    const dbSpansPromise = collectDbSpans(traceId, hasSpanNames('INSERT logs', 'INSERT audit_logs'));

    await request.get('/api/db-multi-test?method=sql-template-multi', { headers });

    const dbSpans = await dbSpansPromise;
    expect(dbSpans.length).toBeGreaterThan(0);

    const logsInsertSpan = dbSpans.find(span => span.name === 'INSERT logs');
    const auditLogsInsertSpan = dbSpans.find(span => span.name === 'INSERT audit_logs');

    expect(logsInsertSpan).toBeDefined();
    expect(logsInsertSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'INSERT logs' },
      'db.query.text': { type: 'string', value: 'INSERT INTO logs (message) VALUES (?)' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      ...(RUNTIME !== 'cloudflare' && { 'db.namespace': { type: 'string', value: 'db.sqlite' } }),
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });

    expect(auditLogsInsertSpan).toBeDefined();
    expect(auditLogsInsertSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'INSERT audit_logs' },
      'db.query.text': { type: 'string', value: 'INSERT INTO audit_logs (action) VALUES (?)' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      ...(RUNTIME !== 'cloudflare' && { 'db.namespace': { type: 'string', value: 'users_db.sqlite' } }),
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('creates correct span count for multiple database operations', async ({ request }) => {
    const { traceId, headers } = createRequestTrace();
    const dbSpansPromise = collectDbSpans(traceId, dbSpans => dbSpans.length >= 9);

    await request.get('/api/db-multi-test?method=multiple-dbs', { headers });

    const dbSpans = await dbSpansPromise;

    // We should have multiple spans:
    // - 3 CREATE TABLE (exec) spans
    // - 3 INSERT (exec) spans
    // - 3 SELECT (prepare + get) spans
    // Total should be at least 9 spans
    expect(dbSpans.length).toBeGreaterThanOrEqual(9);
  });
});
