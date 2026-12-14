import type { SyncKvStorage } from '@cloudflare/workers-types';
import { SENTRY_OP, SENTRY_ORIGIN, DB_OPERATION_NAME, DB_SYSTEM_NAME } from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import { startSpan } from '@sentry/core';
import { hideSentryKeysFromSyncList } from '../utils/sentryStorageKeys';

const SYNC_KV_METHODS_TO_INSTRUMENT = ['get', 'put', 'delete', 'list'] as const;

type SyncKvMethod = (typeof SYNC_KV_METHODS_TO_INSTRUMENT)[number];

export function instrumentDurableObjectSyncKvStorage(syncKv: SyncKvStorage): SyncKvStorage {
  return new Proxy(syncKv, {
    get(target, prop, _receiver) {
      let original = Reflect.get(target, prop, target);

      if (typeof original !== 'function') {
        return original;
      }

      if (prop === 'list') {
        original = hideSentryKeysFromSyncList(original as SyncKvStorage['list']);
      }

      const methodName = prop as SyncKvMethod;

      if (!SYNC_KV_METHODS_TO_INSTRUMENT.includes(methodName)) {
        return (original as (...args: unknown[]) => unknown).bind(target);
      }

      return function (this: unknown, ...args: unknown[]) {
        return startSpan(
          {
            name: `durable_object_storage_kv_${methodName}`,
            attributes: {
              [SENTRY_OP]: DB,
              [SENTRY_ORIGIN]: 'auto.db.cloudflare.durable_object',
              // keeping the value as close as possible to the Cloudflare Worker KV instrumentation
              // https://github.com/cloudflare/workerd/blob/6b8b11787e2b2a800ab0edd0690bfab3857b0529/src/workerd/api/sync-kv.c%2B%2B#L19
              [DB_SYSTEM_NAME]: 'cloudflare-durable-object-sql',
              [DB_OPERATION_NAME]: methodName,
            },
          },
          () => {
            return (original as (...args: unknown[]) => unknown).apply(target, args);
          },
        );
      };
    },
  });
}
