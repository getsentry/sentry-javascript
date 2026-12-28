import { isObjectLike, _INTERNAL_safeDateNow as safeDateNow } from '@sentry/core';
import type { NitroCacheEntry } from './nitroTypes';

/**
 * Matches the keys of cached functions, handlers and route rules. Nitro 2 has `nitro:functions:` in the key, Nitro 3 has
 * `nitrofunctions.<hash>:`, and both can have the cache base in front, `cache:` by default.
 */
const NITRO_CACHE_KEY_RE = /(?:^|:)nitro:?(?:functions|handlers|routes|routerules)[.:]/;

/**
 * Resolves the `cache.hit` value for an `unstorage` read. `hasItem` returns a boolean directly, `getItems` returns a
 * `{ key, value }[]` where a hit means at least one entry has a value, and for other reads, a hit means there is a value.
 * If Nitro cached that value, it also has to be fresh, because not every storage driver removes expired values.
 */
export function resolveStorageCacheHit(operation: string, key: unknown, result: unknown): boolean {
  if (operation === 'hasItem') {
    return Boolean(result);
  }

  if (operation === 'getItems') {
    return Array.isArray(result) && result.some(item => isObjectLike(item) && item.value != null);
  }

  if (result == null || typeof key !== 'string' || !NITRO_CACHE_KEY_RE.test(key)) {
    return result != null;
  }

  try {
    return isFreshCacheEntry(typeof result === 'string' ? JSON.parse(result) : result);
  } catch {
    return false;
  }
}

/**
 * The storage can return expired and stale entries, which Nitro then resolves again, so these are misses.
 */
export function isFreshCacheEntry(entry: NitroCacheEntry | null | undefined): boolean {
  if (entry?.value === undefined || entry.stale) {
    return false;
  }

  // `expires` comes from the static `maxAge` option, which a `maxAge` on the entry overrides.
  const expires = entry.maxAge == null ? entry.expires : (entry.mtime ?? 0) + entry.maxAge * 1000;
  return expires == null || safeDateNow() <= expires;
}
