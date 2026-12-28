import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import type { NitroCache, NitroCacheStorage } from './nitroTypes';

/** The tracing channel that {@link instrumentNitroCache} publishes to and `nitroIntegration` subscribes to. */
export const NITRO_CACHE_CHANNEL = 'sentry:nitro:cache';

export interface NitroCacheTraceContext {
  operation: 'get' | 'set';
  key: string;
  driver: string;
  /** Whether a `set` deletes the entry. */
  isRemoval?: boolean;
  /** The entry that a `get` read. */
  result?: unknown;
}

type MaybeInstrumentedStorage = NitroCacheStorage & { __sentry_instrumented__?: boolean };

/**
 * Publishes a tracing channel for each read and write of Nitro's cache.
 *
 * The storage is patched in place, because Nitro keeps its own reference to it and `ocache` reads other properties from
 * it, such as `binary`.
 */
export function instrumentNitroCache({ storage, driver }: NitroCache): void {
  const maybeInstrumentedStorage: MaybeInstrumentedStorage = storage;
  if (!diagnosticsChannel.tracingChannel || maybeInstrumentedStorage.__sentry_instrumented__) {
    return;
  }
  maybeInstrumentedStorage.__sentry_instrumented__ = true;

  const channel = diagnosticsChannel.tracingChannel<NitroCacheTraceContext>(NITRO_CACHE_CHANNEL);
  const originalGet = storage.get.bind(storage);
  const originalSet = storage.set.bind(storage);

  storage.get = key => channel.tracePromise(async () => originalGet(key), { operation: 'get', key, driver });

  storage.set = (key, value, options) =>
    channel.tracePromise(async () => originalSet(key, value, options), {
      operation: 'set',
      key,
      driver,
      // `ocache` deletes an entry by setting it to `null`.
      isRemoval: value == null,
    });
}
