import { describe, expect, it } from 'vitest';
import { resolveStorageCacheHit } from '../../../src/integrations/nitro/cacheHit';

const EXPIRED_ENTRY = { value: 1, expires: Date.now() - 1 };

describe('resolveStorageCacheHit', () => {
  it.each([
    'nitro:functions:getUser:1.json',
    'cache:nitro:functions:getUser:1.json',
    'cache:nitro:routes:route:index.json',
    'cache:nitro:route-rules:route:index.json',
    'nitrofunctions.3aFYDY_G88:getUser:1.json',
    'cache:nitrohandlers.3aFYDY_G88:route:index.json',
    'cache:nitrorouterules.3aFYDY_G88:route:index.json',
  ])('is a miss for an expired entry of Nitro with the key `%s`', key => {
    expect(resolveStorageCacheHit('getItem', key, EXPIRED_ENTRY)).toBe(false);
  });

  it('reads the serialized entries that storage drivers return', () => {
    const key = 'nitrofunctions.3aFYDY_G88:getUser:1.json';

    expect(resolveStorageCacheHit('getItem', key, JSON.stringify({ value: 1, expires: Date.now() + 60_000 }))).toBe(
      true,
    );
    expect(resolveStorageCacheHit('getItem', key, JSON.stringify(EXPIRED_ENTRY))).toBe(false);
  });

  it('is a hit for a value of the app that looks like an expired entry', () => {
    expect(resolveStorageCacheHit('getItem', 'coupons:1', EXPIRED_ENTRY)).toBe(true);
  });

  it('knows when an entry expires that Nitro refreshed without storing `expires`', () => {
    const now = Date.now();
    const read = (entry: object, key = 'refreshed:1'): boolean =>
      resolveStorageCacheHit('getItem', `nitro:functions:${key}.json`, { value: 1, ...entry });

    expect(read({ integrity: 'a', mtime: now - 90_000, expires: now - 30_000 })).toBe(false);
    expect(read({ integrity: 'a', mtime: now - 30_000 })).toBe(true);
    expect(read({ integrity: 'a', mtime: now - 90_000 })).toBe(false);
    expect(read({ integrity: 'a', mtime: now - 90_000 }, 'refreshed:2')).toBe(false);
    // Apps can set the same `integrity` for functions with another `maxAge`.
    expect(read({ integrity: 'a', mtime: now - 90_000 }, 'other:1')).toBe(true);
    // Another integrity means that the cache options changed, so the entry can have another `maxAge`.
    expect(read({ integrity: 'b', mtime: now - 90_000 })).toBe(true);
  });
});
