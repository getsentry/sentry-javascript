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
  captureException,
  debug,
  getClient,
  handleCallbackErrors,
  hasSpanStreamingEnabled,
  isObjectLike,
  type SpanAttributes,
  startSpan,
  type StartSpanOptions,
} from '@sentry/core';
import { flushIfServerless } from '@sentry/core/server';
import { instrumentNitroCache, rememberStorageEntryLifetime, resolveStorageCacheHit } from '@sentry/server-utils';
import type { Driver, Storage } from 'unstorage';

/**
 * The Nitro-specific Storage interface that extends unstorage's Storage with `getMounts`.
 * Both nitropack and nitro expose a storage with this shape at runtime.
 */
interface NitroStorage extends Storage {
  getMounts(): Array<{ base: string; driver: Driver }>;
}

type MaybeInstrumented<T> = T & {
  __sentry_instrumented__?: boolean;
};

type MaybeInstrumentedDriver = MaybeInstrumented<Driver>;

type DriverMethod = keyof Driver;

/**
 * Methods that should have an attribute to indicate a cache hit.
 */
const CACHE_HIT_METHODS = new Set<DriverMethod>(['hasItem', 'getItem', 'getItemRaw', 'getItems']);

/**
 * Maps each unstorage method to a convention cache op. Reads (including existence and key
 * listing) are `cache.get`, writes are `cache.put`, and deletions are `cache.remove`.
 * The precise method stays available on `db.operation.name`.
 */
const METHOD_SPAN_OPS = {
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
} as const satisfies Partial<Record<DriverMethod, string>>;

/**
 * Creates the Nitro storage plugin setup by instrumenting all relevant storage drivers.
 *
 * The `useStorage` parameter is typed as `() => unknown` because nitropack (Nitro v2) and nitro (Nitro v3+) define `StorageValue` differently.
 * Cast to `NitroStorage` is safe since all Nitro versions expose `getMounts()` at runtime.
 */
export function createStoragePlugin(useStorage: () => unknown, userStorageMounts: string[]): void {
  // This runs at runtime when the Nitro server starts
  const storage = useStorage() as NitroStorage;
  // Mounts are suffixed with a colon, so we need to add it to the set items
  const userMounts = new Set(userStorageMounts.map(m => `${m}:`));

  debug.log('[storage] Starting to instrument storage drivers...');

  // Adds cache mount to handle Nitro's cache calls
  // Nitro uses the mount to cache functions and event handlers
  // https://nitro.build/guide/cache
  userMounts.add('cache:');
  // In production, unless the user configured a specific cache driver, Nitro will use the memory driver at root mount.
  // Either way, we need to instrument the root mount as well.
  userMounts.add('');

  // Get all mounted storage drivers
  const mounts = storage.getMounts();
  for (const mount of mounts) {
    // Skip excluded mounts and root mount
    if (!userMounts.has(mount.base)) {
      continue;
    }

    instrumentDriver(mount.driver, mount.base);
  }

  // Wrap the mount method to instrument future mounts
  storage.mount = wrapStorageMount(storage);
}

/**
 * Instruments a driver by wrapping all method calls using proxies.
 */
function instrumentDriver(driver: MaybeInstrumentedDriver, mountBase: string): Driver {
  // Already instrumented, skip...
  if (driver.__sentry_instrumented__) {
    debug.log(`[storage] Driver already instrumented: "${driver.name}". Skipping...`);

    return driver;
  }

  debug.log(`[storage] Instrumenting driver: "${driver.name}" on mount: "${mountBase}"`);

  // List of driver methods to instrument
  // get/set/remove are aliases and already use their {method}Item methods
  const methodsToInstrument: DriverMethod[] = [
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
  ];

  for (const methodName of methodsToInstrument) {
    const original = driver[methodName];
    // Skip if method doesn't exist on this driver
    if (typeof original !== 'function') {
      continue;
    }

    // Replace with instrumented
    driver[methodName] = createMethodWrapper(original, methodName, driver, mountBase);
  }

  // Mark as instrumented
  driver.__sentry_instrumented__ = true;

  return driver;
}

/**
 * Creates an instrumented method for the given method.
 */
function createMethodWrapper(
  original: (...args: unknown[]) => unknown,
  methodName: DriverMethod,
  driver: Driver,
  mountBase: string,
): (...args: unknown[]) => unknown {
  return new Proxy(original, {
    async apply(target, thisArg, args) {
      const options = createSpanStartOptions(methodName, driver, mountBase, args);

      debug.log(`[storage] Running method: "${methodName}" on driver: "${driver.name ?? 'unknown'}"`);

      if (methodName === 'setItem') {
        rememberStorageEntryLifetime(args[0], args[1], args[2]);
      }

      return traceCacheOperation(
        options,
        () => target.apply(thisArg, args),
        CACHE_HIT_METHODS.has(methodName) ? result => resolveStorageCacheHit(methodName, args[0], result) : undefined,
      );
    },
  });
}

/**
 * Runs a cache operation in a span, optionally recording whether the result was a cache hit.
 */
function traceCacheOperation(
  options: StartSpanOptions,
  operation: () => unknown,
  getCacheHit?: (result: unknown) => boolean,
): Promise<unknown> {
  return handleCallbackErrors(
    () =>
      startSpan(options, async span => {
        const result = await operation();

        if (getCacheHit) {
          span.setAttribute(CACHE_HIT, getCacheHit(result));
        }

        return result;
      }),
    captureCacheError,
    () => {
      void flushIfServerless();
    },
  );
}

/**
 * Instruments the storage that Nitro v3 caches functions and handlers in.
 *
 * Unlike Nitro v2, Nitro v3 only writes its cache to KV storage with the `kv` cache driver, so the KV
 * driver instrumentation doesn't see the default `memory` or the `fs` cache driver.
 */
export function instrumentCacheStorage(
  storage: Parameters<typeof instrumentNitroCache>[0],
  driverName: string,
): Parameters<typeof instrumentNitroCache>[0] {
  return instrumentNitroCache(storage, driverName, { origin: 'auto.cache.nuxt', onError: captureCacheError });
}

function captureCacheError(error: unknown): void {
  captureException(error, { mechanism: { handled: false, type: 'auto.cache.nuxt' } });
}

/**
 * Wraps the storage mount method to instrument the driver on future mounts.
 */
function wrapStorageMount(storage: Storage): Storage['mount'] {
  const original: MaybeInstrumented<Storage['mount']> = storage.mount;
  if (original.__sentry_instrumented__) {
    return original;
  }

  function mountWithInstrumentation(base: string, driver: Driver): Storage {
    debug.log(`[storage] Instrumenting mount: "${base}"`);

    const instrumentedDriver = instrumentDriver(driver, base);

    return original(base, instrumentedDriver);
  }

  mountWithInstrumentation.__sentry_instrumented__ = true;

  return mountWithInstrumentation;
}

/**
 * Creates the span start options for the storage method.
 */
function createSpanStartOptions(
  methodName: keyof Driver,
  driver: Driver,
  mountBase: string,
  args: unknown[],
): StartSpanOptions {
  const keys = getCacheKeys(args?.[0], mountBase);
  const cacheOperation = METHOD_SPAN_OPS[methodName as keyof typeof METHOD_SPAN_OPS];
  const cacheOperationName = CACHE_OPERATION_NAMES[cacheOperation];

  const attributes: SpanAttributes = {
    [SENTRY_OP]: cacheOperation,
    [CACHE_OPERATION]: cacheOperationName,
    [SENTRY_ORIGIN]: 'auto.cache.nuxt',
    [CACHE_KEY]: keys.length > 1 ? keys : keys[0],
    [DB_OPERATION_NAME]: methodName,
    [DB_COLLECTION_NAME]: mountBase.replace(/:$/, ''),
    [DB_SYSTEM_NAME]: driver.name ?? 'unknown',
  };

  const client = getClient();
  return {
    // With span streaming, span names have to be low cardinality, so we can't fall back to the cache keys.
    name: client && hasSpanStreamingEnabled(client) ? cacheOperation : keys.join(', '),
    attributes,
  };
}

/**
 * Gets a normalized array of cache keys.
 */
function getCacheKeys(key: unknown, prefix: string): string[] {
  // Handles an array of keys
  if (Array.isArray(key)) {
    return key.map(k => normalizeKey(k, prefix));
  }

  return [normalizeKey(key, prefix)];
}

/**
 * Normalizes the key to a string for `cache.key` attribute.
 */
function normalizeKey(key: unknown, prefix: string): string {
  if (typeof key === 'string') {
    return `${prefix}${key}`;
  }

  // Handles an object with a key property
  if (isObjectLike(key) && 'key' in key) {
    return `${prefix}${key.key}`;
  }

  return `${prefix}${key == null ? '' : String(key)}`;
}
