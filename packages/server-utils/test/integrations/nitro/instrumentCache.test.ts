import { CACHE_HIT, SENTRY_OP } from '@sentry/conventions/attributes';
import { CACHE_GET, CACHE_REMOVE } from '@sentry/conventions/op';
import type { Span } from '@sentry/core';
import { setCurrentClient, spanToStaticSpanJSON } from '@sentry/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { instrumentNitroCache } from '../../../src/integrations/nitro/instrumentCache';
import { getDefaultTestClientOptions, TestClient } from '../../mocks/client';

const ORIGIN = 'auto.cache.test';

let endedSpans: Span[];

function createStorage(entry: unknown = null) {
  return { get: vi.fn(async (_key: string) => entry), set: vi.fn(async (_key: string, _value: unknown) => undefined) };
}

function getSpanData() {
  return endedSpans.map(span => spanToStaticSpanJSON(span).data);
}

describe('instrumentNitroCache', () => {
  beforeEach(() => {
    endedSpans = [];
    const client = new TestClient(getDefaultTestClientOptions({ tracesSampleRate: 1 }));
    setCurrentClient(client);
    client.init();
    client.on('spanEnd', span => endedSpans.push(span));
  });

  it.each([
    ['a missing entry', null, false],
    ['a fresh entry', { value: 1, expires: Date.now() + 60_000 }, true],
    ['a cached `null`', { value: null, expires: Date.now() + 60_000 }, true],
    ['an entry that never expires', { value: 1 }, true],
    ['an expired entry', { value: 1, expires: Date.now() - 1 }, false],
    ['an entry marked as stale', { value: 1, expires: Date.now() + 60_000, stale: true }, false],
    ['a `maxAge` that outlasts `expires`', { value: 1, expires: Date.now() - 1, mtime: Date.now(), maxAge: 60 }, true],
  ])('reads %s', async (key, entry, hit) => {
    const storage = instrumentNitroCache(createStorage(entry), 'memory', { origin: ORIGIN });

    await expect(storage.get(key)).resolves.toBe(entry);

    expect(getSpanData()).toEqual([expect.objectContaining({ [SENTRY_OP]: CACHE_GET, [CACHE_HIT]: hit })]);
  });

  it('knows from the `ttl` of a write when an entry without `expires` expires', async () => {
    const entry = { value: 1, integrity: 'a', mtime: Date.now() - 90_000 };
    const storage = instrumentNitroCache(createStorage(entry), 'fs', { origin: ORIGIN });

    await storage.get('rewritten:1');
    await storage.set('rewritten:1', entry, { ttl: 60 });
    await storage.get('rewritten:1');

    expect(getSpanData().map(data => data[CACHE_HIT])).toEqual([true, undefined, false]);
  });

  it('ignores the `ttl` when an entry is marked as stale, because it is only the remaining time', async () => {
    const entry = { value: 1, integrity: 'a', mtime: Date.now() - 30_000 };
    const storage = instrumentNitroCache(createStorage(entry), 'fs', { origin: ORIGIN });

    await storage.set('marked:1', { ...entry, stale: true }, { ttl: 10 });
    await storage.set('marked:1', entry, { ttl: 60 });
    await storage.get('marked:1');

    expect(getSpanData().at(-1)?.[CACHE_HIT]).toBe(true);
  });

  it('traces a write of `null` as a removal', async () => {
    const storage = instrumentNitroCache(createStorage(), 'memory', { origin: ORIGIN });

    await storage.set('key', null);

    expect(getSpanData()).toEqual([expect.objectContaining({ [SENTRY_OP]: CACHE_REMOVE })]);
  });

  it('passes the error of a failed operation to `onError` and rethrows it', async () => {
    const error = new Error('storage unavailable');
    const original = createStorage();
    original.get.mockRejectedValue(error);
    const onError = vi.fn();
    const storage = instrumentNitroCache(original, 'memory', { origin: ORIGIN, onError });

    await expect(storage.get('key')).rejects.toBe(error);

    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(getSpanData()).toEqual([expect.not.objectContaining({ [CACHE_HIT]: expect.anything() })]);
  });

  it('creates no spans when it is not enabled', async () => {
    const storage = instrumentNitroCache(createStorage(), 'memory', { origin: ORIGIN, isEnabled: () => false });

    await storage.get('key');

    expect(endedSpans).toEqual([]);
  });
});
