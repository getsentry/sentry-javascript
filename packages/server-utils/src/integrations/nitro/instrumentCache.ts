import {
  CACHE_HIT,
  CACHE_KEY,
  CACHE_OPERATION,
  DB_OPERATION_NAME,
  DB_SYSTEM_NAME,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { CACHE_GET, CACHE_PUT, CACHE_REMOVE } from '@sentry/conventions/op';
import {
  CACHE_OPERATION_NAMES,
  getClient,
  hasSpanStreamingEnabled,
  _INTERNAL_safeDateNow as safeDateNow,
  startSpan,
} from '@sentry/core';
import { flushIfServerless } from '@sentry/core/server';
import type { NitroCacheEntry, NitroCacheStorage } from './nitroTypes';

interface InstrumentNitroCacheOptions {
  /** The origin of the cache spans. */
  origin: string;
  /** Called on each operation, because on some runtimes the client changes with each request. */
  isEnabled?: () => boolean;
  /** Called with the error of a failed operation, before it is rethrown. */
  onError?: (error: unknown) => void;
}

/**
 * Creates cache spans for the storage that Nitro 3 caches functions and handlers in. `addNitroCacheInstrumentation` makes
 * the Nitro build call this.
 *
 * The storage is patched in place, because `ocache` reads other properties from it, such as `binary`.
 */
export function instrumentNitroCache<T extends NitroCacheStorage>(
  storage: T,
  driver: string,
  { origin, isEnabled, onError }: InstrumentNitroCacheOptions,
): T {
  const originalGet = storage.get.bind(storage);
  const originalSet = storage.set.bind(storage);

  async function trace(
    method: 'get' | 'set',
    op: typeof CACHE_GET | typeof CACHE_PUT | typeof CACHE_REMOVE,
    key: string,
    operation: () => unknown,
  ): Promise<unknown> {
    if (isEnabled && !isEnabled()) {
      return operation();
    }

    const client = getClient();

    try {
      return await startSpan(
        {
          // With span streaming, span names have to be low cardinality, so we can't fall back to the cache key.
          name: client && hasSpanStreamingEnabled(client) ? op : key,
          attributes: {
            [SENTRY_OP]: op,
            [CACHE_OPERATION]: CACHE_OPERATION_NAMES[op],
            [SENTRY_ORIGIN]: origin,
            [CACHE_KEY]: key,
            [DB_OPERATION_NAME]: method,
            [DB_SYSTEM_NAME]: driver,
          },
        },
        async span => {
          const result = await operation();
          if (method === 'get') {
            span.setAttribute(CACHE_HIT, isFreshCacheEntry(result as NitroCacheEntry | null | undefined));
          }
          return result;
        },
      );
    } catch (error) {
      onError?.(error);
      throw error;
    } finally {
      void flushIfServerless();
    }
  }

  storage.get = key => trace('get', CACHE_GET, key, () => originalGet(key));

  storage.set = (key, value, options) =>
    // `ocache` deletes an entry by setting it to `null`.
    trace('set', value == null ? CACHE_REMOVE : CACHE_PUT, key, () => originalSet(key, value, options));

  return storage;
}

/**
 * The storage can return expired and stale entries, which Nitro then resolves again, so these are misses.
 */
function isFreshCacheEntry(entry: NitroCacheEntry | null | undefined): boolean {
  if (entry?.value === undefined || entry.stale) {
    return false;
  }

  // `expires` comes from the static `maxAge` option, which a `maxAge` on the entry overrides.
  const expires = entry.maxAge == null ? entry.expires : (entry.mtime ?? 0) + entry.maxAge * 1000;
  return expires == null || safeDateNow() <= expires;
}
