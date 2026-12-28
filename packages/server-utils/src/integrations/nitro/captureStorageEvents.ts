import {
  CACHE_HIT,
  CACHE_KEY,
  CACHE_OPERATION,
  SENTRY_OP,
  SENTRY_ORIGIN,
  DB_COLLECTION_NAME,
  DB_OPERATION_NAME,
  DB_SYSTEM_NAME,
} from '@sentry/conventions/attributes';
import { CACHE_GET, CACHE_PUT, CACHE_REMOVE } from '@sentry/conventions/op';
import {
  CACHE_OPERATION_NAMES,
  getClient,
  GLOBAL_OBJ,
  hasSpanStreamingEnabled,
  isObjectLike,
  _INTERNAL_safeDateNow as safeDateNow,
  startInactiveSpan,
} from '@sentry/core';
import { flushIfServerless } from '@sentry/core/server';
import { bindTracingChannelToSpan } from '../../tracing-channel';
import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import type { NitroCacheTraceContext } from './instrumentCache';
import { NITRO_CACHE_CHANNEL } from './instrumentCache';
import type { NitroCacheEntry, UnstorageTraceContext } from './nitroTypes';

const ORIGIN = 'auto.cache.nitro';

type GlobalWithStorageChannels = typeof GLOBAL_OBJ & {
  __SENTRY_NITRO_STORAGE_CHANNELS_INSTRUMENTED__?: boolean;
};

const TRACED_OPERATIONS = [
  'hasItem',
  'getItem',
  'getItemRaw',
  'getItems',
  'setItem',
  'setItemRaw',
  'setItems',
  'removeItem',
  'getKeys',
  'clear',
] as const;

type TracedOperation = (typeof TRACED_OPERATIONS)[number];

const CACHE_HIT_OPERATIONS = new Set<TracedOperation>(['hasItem', 'getItem', 'getItemRaw', 'getItems']);

/**
 * Maps each unstorage operation to a convention cache op. Reads (including existence and key
 * listing) are `cache.get`, writes are `cache.put`, and deletions are `cache.remove`.
 * The precise operation stays available on `db.operation.name`.
 */
const OPERATION_SPAN_OPS = {
  hasItem: CACHE_GET,
  getItem: CACHE_GET,
  getItemRaw: CACHE_GET,
  getItems: CACHE_GET,
  getKeys: CACHE_GET,
  setItem: CACHE_PUT,
  setItemRaw: CACHE_PUT,
  setItems: CACHE_PUT,
  removeItem: CACHE_REMOVE,
  clear: CACHE_REMOVE,
} as const satisfies Record<TracedOperation, string>;

const CACHED_FN_HANDLERS_RE = /^nitro:(functions|handlers):/i;

/**
 * Subscribes to the tracing channels of unstorage and Nitro's cache, and creates Sentry spans for their operations.
 */
export function captureStorageEvents(): void {
  const globalWithStorageChannels = GLOBAL_OBJ as GlobalWithStorageChannels;
  if (globalWithStorageChannels.__SENTRY_NITRO_STORAGE_CHANNELS_INSTRUMENTED__) {
    return;
  }

  for (const operation of TRACED_OPERATIONS) {
    setupStorageTracingChannel(operation);
  }
  setupCacheTracingChannel();

  globalWithStorageChannels.__SENTRY_NITRO_STORAGE_CHANNELS_INSTRUMENTED__ = true;
}

function setupStorageTracingChannel(operation: TracedOperation): void {
  const keys = (data: UnstorageTraceContext): string[] => data.keys ?? [];
  const mountBase = (data: UnstorageTraceContext): string => (data.base ?? '').replace(/:$/, '');

  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<UnstorageTraceContext>(`unstorage.${operation}`),
    data => {
      const cacheKeys = keys(data);
      const cacheOperationName = CACHE_OPERATION_NAMES[OPERATION_SPAN_OPS[operation]];
      const client = getClient();

      return startInactiveSpan({
        // With span streaming, span names have to be low cardinality, so we can't fall back to the cache keys.
        name:
          client && hasSpanStreamingEnabled(client) ? OPERATION_SPAN_OPS[operation] : cacheKeys.join(', ') || operation,
        attributes: {
          [SENTRY_OP]: OPERATION_SPAN_OPS[operation],
          [CACHE_OPERATION]: cacheOperationName,
          [SENTRY_ORIGIN]: ORIGIN,
          [CACHE_KEY]: cacheKeys.length > 1 ? cacheKeys : cacheKeys[0],
          [DB_OPERATION_NAME]: operation,
          [DB_COLLECTION_NAME]: mountBase(data),
          [DB_SYSTEM_NAME]: data.driver?.name ?? 'unknown',
        },
      });
    },
    {
      beforeSpanEnd(span, data) {
        // Error status is set by the binding; the error itself is captured at the request boundary,
        // not here (cache ops aren't an error boundary). Only enrich the success path.
        if (!('error' in data)) {
          const result = (data as { result?: unknown }).result;
          if (CACHE_HIT_OPERATIONS.has(operation)) {
            span.setAttribute(CACHE_HIT, resolveCacheHit(operation, data.keys?.[0], result));
          }
        }

        void flushIfServerless();
      },
    },
  );
}

/**
 * With a cache driver other than `kv`, Nitro's cache doesn't go through unstorage, so it has a channel of its own.
 */
function setupCacheTracingChannel(): void {
  if (!diagnosticsChannel.tracingChannel) {
    return;
  }

  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<NitroCacheTraceContext>(NITRO_CACHE_CHANNEL),
    ({ operation, key, driver, isRemoval }) => {
      const op = operation === 'get' ? CACHE_GET : isRemoval ? CACHE_REMOVE : CACHE_PUT;
      const client = getClient();

      return startInactiveSpan({
        // With span streaming, span names have to be low cardinality, so we can't fall back to the cache key.
        name: client && hasSpanStreamingEnabled(client) ? op : key,
        attributes: {
          [SENTRY_OP]: op,
          [CACHE_OPERATION]: CACHE_OPERATION_NAMES[op],
          [SENTRY_ORIGIN]: ORIGIN,
          [CACHE_KEY]: key,
          [DB_OPERATION_NAME]: operation,
          [DB_SYSTEM_NAME]: driver,
        },
      });
    },
    {
      beforeSpanEnd(span, data) {
        if (data.operation === 'get' && !('error' in data)) {
          span.setAttribute(CACHE_HIT, isFreshCacheEntry(data.result as NitroCacheEntry | null | undefined));
        }

        void flushIfServerless();
      },
    },
  );
}

/**
 * The storage returns expired and stale entries too, which Nitro then resolves again, so these are misses.
 */
function isFreshCacheEntry(entry: NitroCacheEntry | null | undefined): boolean {
  if (entry?.value === undefined || entry.stale) {
    return false;
  }

  // `expires` comes from the static `maxAge` option, which a `maxAge` on the entry overrides.
  const expires = entry.maxAge == null ? entry.expires : (entry.mtime ?? 0) + entry.maxAge * 1000;
  return expires == null || safeDateNow() <= expires;
}

/**
 * Resolves the `cache.hit` value for a read operation. `hasItem` returns a boolean directly,
 * `getItems` returns a `{ key, value }[]` where a hit means at least one entry has a value,
 * and single-key reads fall back to the value-based `isCacheHit` check.
 */
function resolveCacheHit(operation: TracedOperation, key: unknown, result: unknown): boolean {
  if (operation === 'hasItem') {
    return Boolean(result);
  }

  if (operation === 'getItems') {
    return Array.isArray(result) && result.some(item => isObjectLike(item) && item.value != null);
  }

  return isCacheHit(key, result);
}

interface CacheEntry<T = unknown> {
  value?: T;
  expires?: number;
}

interface ResponseCacheEntry {
  status?: number;
  body?: unknown;
  headers?: Record<string, string | undefined>;
}

function isCacheHit(key: unknown, value: unknown): boolean {
  try {
    const isEmpty = value == null;
    if (isEmpty || typeof key !== 'string' || !CACHED_FN_HANDLERS_RE.test(key)) {
      return !isEmpty;
    }

    const entry = typeof value === 'string' ? (JSON.parse(value) as CacheEntry) : (value as CacheEntry);

    return validateCacheEntry(key, entry);
  } catch {
    return false;
  }
}

function validateCacheEntry(
  key: string,
  entry: CacheEntry | CacheEntry<ResponseCacheEntry & { status: number }>,
): boolean {
  if (entry.value == null) {
    return false;
  }

  if (safeDateNow() > (entry.expires || 0)) {
    return false;
  }

  if (isResponseCacheEntry(key, entry)) {
    if ((entry.value.status ?? 0) >= 400) {
      return false;
    }

    if (entry.value.body === undefined) {
      return false;
    }

    if (entry.value.headers?.etag === 'undefined' || entry.value.headers?.['last-modified'] === 'undefined') {
      return false;
    }
  }

  return true;
}

function isResponseCacheEntry(key: string, _: CacheEntry): _ is CacheEntry<ResponseCacheEntry & { status: number }> {
  return key.startsWith('nitro:handlers:');
}
