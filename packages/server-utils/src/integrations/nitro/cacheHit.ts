import { isObjectLike, LRUMap, _INTERNAL_safeDateNow as safeDateNow } from '@sentry/core';
import type { NitroCacheEntry } from './nitroTypes';

/**
 * Matches the keys of cached functions, handlers and route rules. Nitro 2 and the Nitro 3 betas up to `3.0.260610-beta`
 * have `nitro:functions:` in the key, later versions have `nitrofunctions.<hash>:`. All of them can have the cache base in
 * front, `cache:` by default.
 */
const NITRO_CACHE_KEY_RE = /(?:^|:)nitro:?(?:functions|handlers|routes|route-?rules)[.:]/;

/** How long entries are fresh in milliseconds, see {@link getLifetimeKey}. */
const ENTRY_LIFETIMES = /* @__PURE__ */ new LRUMap<string, number>(1000);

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
    return isFreshCacheEntry(key, parseCacheEntry(result));
  } catch {
    return false;
  }
}

/**
 * Remembers how long an entry is fresh that Nitro writes to an `unstorage` driver. See {@link rememberEntryLifetime}.
 */
export function rememberStorageEntryLifetime(key: unknown, value: unknown, options: unknown): void {
  const ttl = isObjectLike(options) ? options.ttl : undefined;
  if (typeof ttl !== 'number' || typeof key !== 'string' || !NITRO_CACHE_KEY_RE.test(key)) {
    return;
  }

  try {
    rememberEntryLifetime(key, parseCacheEntry(value), ttl);
  } catch {
    // Not an entry of Nitro
  }
}

/**
 * The storage can return expired and stale entries, which Nitro then resolves again, so these are misses. An entry with an
 * unknown lifetime counts as a hit: it either never expires, or most storage drivers would have removed it.
 */
export function isFreshCacheEntry(key: string, entry: NitroCacheEntry | null | undefined): boolean {
  if (entry?.value === undefined) {
    return false;
  }

  const expires = getExpires(key, entry);
  return !entry.stale && (expires == null || safeDateNow() <= expires);
}

/**
 * When Nitro replaces an entry, it can drop `expires`, and nothing else in the entry tells how long it is fresh. So we
 * remember the lifetime from an earlier read, or else from the `ttl` of the write.
 */
export function rememberEntryLifetime(key: string, entry: NitroCacheEntry | null | undefined, ttl?: number): void {
  // When `ocache` marks an entry as stale, the `ttl` is only the remaining time.
  if (!ttl || !entry || entry.stale || entry.expires != null || entry.maxAge != null) {
    return;
  }

  // The `ttl` can include `staleMaxAge`, so a lifetime from an earlier read is more accurate.
  const lifetimeKey = getLifetimeKey(key, entry);
  if (ENTRY_LIFETIMES.get(lifetimeKey) === undefined) {
    ENTRY_LIFETIMES.set(lifetimeKey, ttl * 1000);
  }
}

function getExpires(key: string, entry: NitroCacheEntry): number | undefined {
  const { expires, maxAge, mtime = 0 } = entry;

  // `expires` comes from the static `maxAge` option, which a `maxAge` on the entry overrides.
  if (maxAge != null) {
    return mtime + maxAge * 1000;
  }

  const lifetimeKey = getLifetimeKey(key, entry);
  if (expires != null) {
    ENTRY_LIFETIMES.set(lifetimeKey, expires - mtime);
    return expires;
  }

  const lifetime = ENTRY_LIFETIMES.get(lifetimeKey);
  return lifetime == null ? undefined : mtime + lifetime;
}

/**
 * All entries of a cached function have the same lifetime, so this leaves out the last part of the cache key, which comes
 * from the arguments. The integrity changes with the cache options, but it isn't enough on its own, because apps can set
 * the same `integrity` for functions with different lifetimes.
 */
function getLifetimeKey(key: string, { integrity }: NitroCacheEntry): string {
  return `${key.slice(0, key.lastIndexOf(':'))}:${integrity}`;
}

function parseCacheEntry(value: unknown): NitroCacheEntry | null | undefined {
  return typeof value === 'string' ? JSON.parse(value) : (value as NitroCacheEntry | null | undefined);
}
