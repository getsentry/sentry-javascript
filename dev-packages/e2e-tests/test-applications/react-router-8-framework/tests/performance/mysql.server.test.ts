import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { collectStreamedSpans, getSpanOp } from '@sentry-internal/test-utils';
import { APP_NAME } from '../constants';

// Under span streaming the mysql span name is the query summary, so both queries here are named
// `SELECT`. `db.query.text` is what tells them apart.
test.describe('server - mysql db spans', () => {
  test('a real mysql query emits a db span with orchestrion-channel attributes', async ({ request }) => {
    const traceId = randomUUID().replaceAll('-', '');
    const spansPromise = collectStreamedSpans(
      APP_NAME,
      spansOfTrace =>
        spansOfTrace.some(span => getSpanOp(span) === 'http.server' && span.is_segment && span.trace_id === traceId) &&
        spansOfTrace.some(span => getSpanOp(span) === 'db'),
    );

    const res = await request.get('/performance/db-mysql', {
      headers: { 'sentry-trace': `${traceId}-1121201211212012-1` },
    });
    expect(res.status()).toBe(200);

    const spans = await spansPromise;
    const dbSpans = spans.filter(span => getSpanOp(span) === 'db');

    const firstQuery = dbSpans.find(span => span.attributes['db.query.text']?.value === 'SELECT ? + ? AS solution');
    expect(firstQuery).toBeDefined();
    expect(firstQuery!.name).toBe('SELECT');
    expect(firstQuery!.attributes['sentry.origin']?.value).toBe('auto.db.mysql');
    expect(firstQuery!.attributes['db.system.name']?.value).toBe('mysql');
    expect(firstQuery!.attributes['server.address']?.value).toBe('127.0.0.1');
    expect(firstQuery!.attributes['server.port']?.value).toBe(3306);
    expect(firstQuery!.attributes['db.user']?.value).toBe('root');
  });

  test('a nested query lands on the same segment (async context restored)', async ({ request }) => {
    const traceId = randomUUID().replaceAll('-', '');
    const spansPromise = collectStreamedSpans(
      APP_NAME,
      spansOfTrace =>
        spansOfTrace.some(span => getSpanOp(span) === 'http.server' && span.is_segment && span.trace_id === traceId) &&
        spansOfTrace.filter(span => getSpanOp(span) === 'db').length >= 2,
    );

    const res = await request.get('/performance/db-mysql', {
      headers: { 'sentry-trace': `${traceId}-1121201211212012-1` },
    });
    expect(res.status()).toBe(200);

    const spans = await spansPromise;

    // These are scoped to the http.server segment's trace, so both queries landing here is what proves
    // the nested one kept the async context.
    const queryTexts = spans
      .filter(span => getSpanOp(span) === 'db')
      .map(span => span.attributes['db.query.text']?.value);
    expect(queryTexts).toContain('SELECT ? + ? AS solution');
    expect(queryTexts).toContain('SELECT NOW()');
  });
});
