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
import { CACHE_OPERATION_NAMES, getClient, GLOBAL_OBJ, hasSpanStreamingEnabled, startInactiveSpan } from '@sentry/core';
import { flushIfServerless } from '@sentry/core/server';
import { bindTracingChannelToSpan } from '../../tracing-channel';
import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import { resolveStorageCacheHit } from './cacheHit';
import type { UnstorageTraceContext } from './nitroTypes';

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

/**
 * Subscribes to unstorage tracing channels and creates Sentry spans for storage operations.
 */
export function captureStorageEvents(): void {
  const globalWithStorageChannels = GLOBAL_OBJ as GlobalWithStorageChannels;
  if (globalWithStorageChannels.__SENTRY_NITRO_STORAGE_CHANNELS_INSTRUMENTED__) {
    return;
  }

  for (const operation of TRACED_OPERATIONS) {
    setupStorageTracingChannel(operation);
  }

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
            span.setAttribute(CACHE_HIT, resolveStorageCacheHit(operation, data.keys?.[0], result));
          }
        }

        void flushIfServerless();
      },
    },
  );
}
