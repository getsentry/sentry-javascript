import { isObjectLike, LRUMap, _INTERNAL_safeDateNow as safeDateNow } from '@sentry/core';
import type { NitroCacheEntry } from './nitroTypes';

/**
 * Matches the keys of cached functions, handlers and route rules. Nitro 2 and the Nitro 3 betas up to `3.0.260610-beta`
 * have `nitro:functions:` in the key, later versions have `nitrofunctions.<hash>:`. All of them can have the cache base in
 * front, `cache:` by default.
 */
const NITRO_CACHE_KEY_RE = /(?:^|:)nitro:?(?:functions|handlers|routes|route-?rules)[.:]/;

/** How long entries are fresh in milliseconds, by cache key and integrity. */
const ENTRY_LIFETIMES = /* @__PURE__ */ new LRUMap<string, number>(1000);

/**
 * Resolves the `cache.hit` value for an `unstorage` read. `hasItem` returns a boolean directly, `getItems` returns a
 * `{ key, value }[]` where a hit means at least one entry has a value, and for other reads, a hit means there is a value.
 * If Nitro cached that value, it also has to be fresh, because not every storage driver removes expired values. The result
 * is `undefined` when we can't tell whether it is.
 */
export function resolveStorageCacheHit(operation: string, key: unknown, result: unknown): boolean | undefined {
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
    return resolveEntryCacheHit(key, typeof result === 'string' ? JSON.parse(result) : result);
  } catch {
    return false;
  }
}

/**
 * The storage can return expired and stale entries, which Nitro then resolves again, so these are misses. An entry without
 * a known expiry can be fresh, expired, or never expire, so the result is `undefined`.
 */
export function resolveEntryCacheHit(key: string, entry: NitroCacheEntry | null | undefined): boolean | undefined {
  if (entry?.value === undefined || entry.stale) {
    return false;
  }

  const expires = getExpires(key, entry);
  return expires == null ? undefined : safeDateNow() <= expires;
}

/**
 * With `swr: false`, Nitro drops `expires` from an entry when it resolves the value again, and nothing else in the entry
 * tells how long it is fresh. Nitro always reads the old entry before that, so we remember the lifetime from there.
 */
function getExpires(key: string, { expires, integrity, maxAge, mtime = 0 }: NitroCacheEntry): number | undefined {
  // `expires` comes from the static `maxAge` option, which a `maxAge` on the entry overrides.
  if (maxAge != null) {
    return mtime + maxAge * 1000;
  }

  // The integrity changes with the cache options, so a lifetime from before a deploy doesn't apply to newer entries.
  const lifetimeKey = `${key}:${integrity}`;

  if (expires != null) {
    ENTRY_LIFETIMES.set(lifetimeKey, expires - mtime);
    return expires;
  }

  const lifetime = ENTRY_LIFETIMES.get(lifetimeKey);
  return lifetime == null ? undefined : mtime + lifetime;
}
