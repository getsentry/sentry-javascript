import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment } from '@sentry-internal/test-utils';

test.describe('Cache Instrumentation', () => {
  const SEMANTIC_ATTRIBUTE_CACHE_KEY = 'cache.key';
  const SEMANTIC_ATTRIBUTE_CACHE_HIT = 'cache.hit';

  async function collectCacheSpans() {
    const spans = await collectStreamedSpansUntilSegment(
      'nitro-3',
      span => span.attributes['http.route']?.value === '/api/test-cache',
    );

    return spans.filter(span => span.attributes['sentry.origin']?.value === 'auto.cache.nitro');
  }

  test('instruments cachedFunction and cachedHandler calls and creates spans with correct attributes', async ({
    request,
  }) => {
    const cacheSpansPromise = collectCacheSpans();

    const response = await request.get('/api/test-cache');
    expect(response.status()).toBe(200);

    const allCacheSpans = await cacheSpansPromise;
    expect(allCacheSpans.length).toBeGreaterThan(0);

    const findSpansByMethod = (method: string) =>
      allCacheSpans.filter(span => span.attributes['db.operation.name']?.value === method);

    const getCacheKey = (span: (typeof allCacheSpans)[number]) => span.attributes[SEMANTIC_ATTRIBUTE_CACHE_KEY]?.value;

    // get spans for cachedFunction - should have both cache miss and cache hit
    const getSpans = findSpansByMethod('get');
    expect(getSpans.length).toBeGreaterThan(0);

    // Find cache miss (first call to getCachedUser('123'))
    const cacheMissSpan = getSpans.find(
      span =>
        typeof getCacheKey(span) === 'string' &&
        (getCacheKey(span) as string).includes('user:123') &&
        !span.attributes[SEMANTIC_ATTRIBUTE_CACHE_HIT]?.value,
    );
    expect(cacheMissSpan).toBeDefined();
    expect(cacheMissSpan?.attributes).toMatchObject({
      'sentry.op': { type: 'string', value: 'cache.get' },
      'sentry.origin': { type: 'string', value: 'auto.cache.nitro' },
      [SEMANTIC_ATTRIBUTE_CACHE_HIT]: { type: 'boolean', value: false },
      'db.operation.name': { type: 'string', value: 'get' },
      'db.system.name': { type: 'string', value: 'memory' },
    });

    // Find cache hit (second call to getCachedUser('123'))
    const cacheHitSpan = getSpans.find(
      span =>
        typeof getCacheKey(span) === 'string' &&
        (getCacheKey(span) as string).includes('user:123') &&
        span.attributes[SEMANTIC_ATTRIBUTE_CACHE_HIT]?.value,
    );
    expect(cacheHitSpan).toBeDefined();
    expect(cacheHitSpan?.attributes).toMatchObject({
      'sentry.op': { type: 'string', value: 'cache.get' },
      'sentry.origin': { type: 'string', value: 'auto.cache.nitro' },
      [SEMANTIC_ATTRIBUTE_CACHE_HIT]: { type: 'boolean', value: true },
      'db.operation.name': { type: 'string', value: 'get' },
      'db.system.name': { type: 'string', value: 'memory' },
    });

    // set spans for cachedFunction - when cache miss occurs, value is set
    const setSpans = findSpansByMethod('set');
    expect(setSpans.length).toBeGreaterThan(0);

    const cacheSetSpan = setSpans.find(
      span => typeof getCacheKey(span) === 'string' && (getCacheKey(span) as string).includes('user:123'),
    );
    expect(cacheSetSpan).toBeDefined();
    expect(cacheSetSpan?.attributes).toMatchObject({
      'sentry.op': { type: 'string', value: 'cache.put' },
      'sentry.origin': { type: 'string', value: 'auto.cache.nitro' },
      'db.operation.name': { type: 'string', value: 'set' },
      'db.system.name': { type: 'string', value: 'memory' },
    });

    // Spans for different cached functions
    const dataKeySpans = getSpans.filter(
      span => typeof getCacheKey(span) === 'string' && (getCacheKey(span) as string).includes('data:test-key'),
    );
    expect(dataKeySpans.length).toBeGreaterThan(0);

    // Spans for cachedHandler
    const cachedHandlerSpans = getSpans.filter(
      span => typeof getCacheKey(span) === 'string' && (getCacheKey(span) as string).includes('cachedHandler'),
    );
    expect(cachedHandlerSpans.length).toBeGreaterThan(0);

    // Verify all cache spans have OK status and are nested under the request's segment span
    allCacheSpans.forEach(span => {
      expect(span.status).toBe('ok');
      expect(span.is_segment).toBe(false);
      expect(span.parent_span_id).toBeDefined();
    });
  });

  test('correctly tracks cache hits and misses for cachedFunction', async ({ request }) => {
    const uniqueUser = `test-${Date.now()}`;
    const uniqueData = `data-${Date.now()}`;

    const cacheSpansPromise = collectCacheSpans();

    await request.get(`/api/test-cache?user=${uniqueUser}&data=${uniqueData}`);

    const allCacheSpans = await cacheSpansPromise;
    expect(allCacheSpans.length).toBeGreaterThan(0);

    const allGetItemSpans = allCacheSpans.filter(span => span.attributes['sentry.op']?.value === 'cache.get');
    const allSetItemSpans = allCacheSpans.filter(span => span.attributes['sentry.op']?.value === 'cache.put');

    expect(allGetItemSpans.length).toBeGreaterThan(0);
    expect(allSetItemSpans.length).toBeGreaterThan(0);

    const cacheMissSpans = allGetItemSpans.filter(
      span => span.attributes[SEMANTIC_ATTRIBUTE_CACHE_HIT]?.value === false,
    );
    const cacheHitSpans = allGetItemSpans.filter(span => span.attributes[SEMANTIC_ATTRIBUTE_CACHE_HIT]?.value === true);

    // At least one cache miss (first calls to getCachedUser and getCachedData)
    expect(cacheMissSpans.length).toBeGreaterThanOrEqual(1);

    // At least one cache hit (second calls to getCachedUser and getCachedData)
    expect(cacheHitSpans.length).toBeGreaterThanOrEqual(1);
  });
});
