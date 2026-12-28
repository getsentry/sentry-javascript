import { describe, expect, it } from 'vitest';
import { resolveStorageCacheHit } from '../../../src/integrations/nitro/cacheHit';

const EXPIRED_ENTRY = { value: 1, expires: Date.now() - 1 };

describe('resolveStorageCacheHit', () => {
  it.each([
    'nitro:functions:getUser:1.json',
    'cache:nitro:functions:getUser:1.json',
    'cache:nitro:routes:route:index.json',
    'nitrofunctions.3aFYDY_G88:getUser:1.json',
    'cache:nitrohandlers.3aFYDY_G88:route:index.json',
    'cache:nitrorouterules.3aFYDY_G88:route:index.json',
  ])('is a miss for an expired entry of Nitro with the key `%s`', key => {
    expect(resolveStorageCacheHit('getItem', key, EXPIRED_ENTRY)).toBe(false);
  });

  it('reads the serialized entries that storage drivers return', () => {
    const key = 'nitrofunctions.3aFYDY_G88:getUser:1.json';

    expect(resolveStorageCacheHit('getItem', key, JSON.stringify({ value: 1 }))).toBe(true);
    expect(resolveStorageCacheHit('getItem', key, JSON.stringify(EXPIRED_ENTRY))).toBe(false);
  });

  it('is a hit for a value of the app that looks like an expired entry', () => {
    expect(resolveStorageCacheHit('getItem', 'coupons:1', EXPIRED_ENTRY)).toBe(true);
  });
});
