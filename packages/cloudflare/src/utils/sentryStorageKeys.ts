import type {
  DurableObjectListOptions,
  DurableObjectTransaction,
  SyncKvListOptions,
  SyncKvStorage,
} from '@cloudflare/workers-types';
import { AGENT_CONVERSATION_ID_STORAGE_KEY } from '../instrumentations/agents/types';
import { getTraceLinkKey } from './traceLinks';

/**
 * Every entry the SDK writes to the storage of a Durable Object. User code shares that key space, so
 * these must not show up when it lists its own entries.
 */
const SENTRY_STORAGE_KEYS = [getTraceLinkKey('alarm'), AGENT_CONVERSATION_ID_STORAGE_KEY];

/** The runtime rejects a `limit` that does not fit into a signed 32-bit integer. */
const MAX_LIST_LIMIT = 2 ** 31 - 1;

/** The global `Iterator` is not available in every supported runtime. */
const ITERATOR_PROTOTYPE: object = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));

type AsyncList = DurableObjectTransaction['list'];

export function hideSentryKeysFromList(list: AsyncList): AsyncList {
  return async function <T>(this: unknown, options?: DurableObjectListOptions): Promise<Map<string, T>> {
    const entries = (await Reflect.apply(list, this, [widenLimit(options)])) as Map<string, T>;

    for (const key of SENTRY_STORAGE_KEYS) {
      entries.delete(key);
    }

    const limit = getLimit(options);
    if (entries.size > limit) {
      for (const key of [...entries.keys()].slice(limit)) {
        entries.delete(key);
      }
    }

    return entries;
  };
}

export function hideSentryKeysFromSyncList(list: SyncKvStorage['list']): SyncKvStorage['list'] {
  return function <T>(this: unknown, options?: SyncKvListOptions): Iterable<[string, T]> {
    const entries = Reflect.apply(list, this, [widenLimit(options)]) as Iterable<[string, T]>;

    return withoutSentryEntries(entries, getLimit(options));
  };
}

export function hideSentryKeysFromTransaction(transaction: DurableObjectTransaction): DurableObjectTransaction {
  return new Proxy(transaction, {
    get(target, prop) {
      // The native methods and getters reject the proxy as `this`.
      const original = Reflect.get(target, prop, target);

      if (typeof original !== 'function') {
        return original;
      }

      const method = original as (...args: unknown[]) => unknown;

      return prop === 'list' ? hideSentryKeysFromList(method as AsyncList).bind(target) : method.bind(target);
    },
  });
}

/**
 * This is not a generator, because `break` and destructuring close a generator for good. The native
 * iterator can be resumed afterwards.
 */
function withoutSentryEntries<T>(entries: Iterable<[string, T]>, limit: number): IterableIterator<[string, T]> {
  const iterator = entries[Symbol.iterator]();
  let remaining = limit;

  // The prototype has the iterator helpers, such as `map` and `toArray`.
  return Object.assign(Object.create(ITERATOR_PROTOTYPE) as IterableIterator<[string, T]>, {
    next(): IteratorResult<[string, T]> {
      let result = iterator.next();

      // This also reads past the limit up to the end. Otherwise the SQLite statement behind the list
      // stays open, and a later `DROP TABLE` fails with `SQLITE_LOCKED`.
      while (!result.done && (remaining < 1 || SENTRY_STORAGE_KEYS.includes(result.value[0]))) {
        result = iterator.next();
      }

      remaining--;

      return result;
    },
  });
}

/** Returns `Infinity` without a usable limit. The runtime gets an invalid limit unchanged and rejects it. */
function getLimit(options: SyncKvListOptions | undefined): number {
  // Like the runtime, this accepts a numeric string.
  const limit = Number(options?.limit);

  return limit >= 1 ? limit : Infinity;
}

/**
 * Raises the limit by the number of SDK entries the list can contain. Without this, a hidden entry
 * would take the place of a user entry.
 */
function widenLimit<T extends SyncKvListOptions>(options: T | undefined): T | undefined {
  const prefix = options?.prefix ?? '';
  const hiddenCount = SENTRY_STORAGE_KEYS.filter(key => key.startsWith(prefix)).length;
  const limit = getLimit(options) + hiddenCount;

  if (!options || !hiddenCount || limit > MAX_LIST_LIMIT) {
    return options;
  }

  // The runtime also reads inherited options, which a spread would drop.
  return Object.create(options, { limit: { value: limit, enumerable: true } }) as T;
}
