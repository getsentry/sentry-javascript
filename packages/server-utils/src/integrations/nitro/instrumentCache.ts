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
import { CACHE_OPERATION_NAMES, getClient, hasSpanStreamingEnabled, startSpan } from '@sentry/core';
import { flushIfServerless } from '@sentry/core/server';
import { isFreshCacheEntry, rememberEntryLifetime } from './cacheHit';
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
            span.setAttribute(CACHE_HIT, isFreshCacheEntry(key, result as NitroCacheEntry | null | undefined));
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

  storage.set = (key, value, options) => {
    rememberEntryLifetime(key, value as NitroCacheEntry | null | undefined, options?.ttl);

    // `ocache` deletes an entry by setting it to `null`.
    return trace('set', value == null ? CACHE_REMOVE : CACHE_PUT, key, () => originalSet(key, value, options));
  };

  return storage;
}
