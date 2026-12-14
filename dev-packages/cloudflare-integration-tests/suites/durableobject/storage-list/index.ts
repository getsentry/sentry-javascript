import * as Sentry from '@sentry/cloudflare';
import { DurableObject } from 'cloudflare:workers';

interface Env {
  SENTRY_DSN: string;
  SQLITE_DURABLE_OBJECT: DurableObjectNamespace<SqliteDurableObjectBase>;
  KV_DURABLE_OBJECT: DurableObjectNamespace<KvDurableObjectBase>;
}

const USER_ENTRIES = { A: 1, b: 2, c: 3 };

async function listAsync(storage: DurableObjectStorage): Promise<Record<string, string[]>> {
  const keys = async (options?: DurableObjectListOptions): Promise<string[]> => [
    ...(await storage.list(options)).keys(),
  ];

  return {
    all: await keys(),
    limited: await keys({ limit: 2 }),
    limitedReverse: await keys({ limit: 3, reverse: true }),
    inheritedOptions: await keys(Object.assign(Object.create({ start: 'B' }), { limit: 2 })),
    sentryPrefix: await keys({ prefix: '__SENTRY' }),
    transaction: await storage.transaction(async txn => [...(await txn.list({ limit: 2 })).keys()]),
  };
}

class SqliteDurableObjectBase extends DurableObject<Env> {
  async run(): Promise<Record<string, unknown>> {
    const { storage } = this.ctx;
    const keys = (options?: SyncKvListOptions): string[] => [...storage.kv.list(options)].map(([key]) => key);

    await storage.put(USER_ENTRIES);
    await storage.put('__SENTRY_AGENT_CONVERSATION_ID__', 'conversation-id');
    await storage.setAlarm(Date.now() + 60_000);

    return {
      storedTraceLink: storage.kv.get('__SENTRY_TRACE_LINK__alarm') !== undefined,
      ...(await listAsync(storage)),
      syncAll: keys(),
      syncLimited: keys({ limit: 2 }),
      syncLimitedReverse: keys({ limit: 3, reverse: true }),
      syncTransaction: storage.transactionSync(() => keys({ limit: 2 })),
      syncResumed: this.resumeList(),
      dropTableAfterLimitedList: this.dropTableAfterLimitedList(),
    };
  }

  // The native iterator stays usable after a `break`.
  private resumeList(): string[][] {
    const iterator = this.ctx.storage.kv.list();
    const [first] = iterator;

    return [[first![0]], [...iterator].map(([key]) => key)];
  }

  // SQLite refuses to drop a table while the statement behind a `kv.list()` is still open.
  private dropTableAfterLimitedList(): string {
    const { kv, sql } = this.ctx.storage;

    sql.exec('CREATE TABLE IF NOT EXISTS test (id INTEGER)');
    const entries = [...kv.list({ limit: 1 })];

    try {
      sql.exec('DROP TABLE test');
      return `dropped after ${entries.length} entry`;
    } catch (error) {
      return String(error);
    }
  }

  async alarm(): Promise<void> {}
}

class KvDurableObjectBase extends DurableObject<Env> {
  async run(): Promise<Record<string, unknown>> {
    const { storage } = this.ctx;

    await storage.put(USER_ENTRIES);
    // SDK versions before 10.56.0 wrote the trace link to KV-backed objects as well, so it can still be there.
    await storage.put('__SENTRY_TRACE_LINK__alarm', { traceId: 'a', spanId: 'b', sampled: true });

    return listAsync(storage);
  }
}

const getOptions = (env: Env): Sentry.CloudflareOptions => ({ dsn: env.SENTRY_DSN, tracesSampleRate: 1.0 });

export const SqliteDurableObject = Sentry.instrumentDurableObjectWithSentry(getOptions, SqliteDurableObjectBase);
export const KvDurableObject = Sentry.instrumentDurableObjectWithSentry(getOptions, KvDurableObjectBase);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname === '/kv') {
      return Response.json(await env.KV_DURABLE_OBJECT.getByName('test').run());
    }

    return Response.json(await env.SQLITE_DURABLE_OBJECT.getByName('test').run());
  },
} satisfies ExportedHandler<Env>;
