import { AsyncLocalStorage } from 'node:async_hooks';
import { tracingChannel } from 'node:diagnostics_channel';
import { EventEmitter } from 'node:events';
import { DB_RESPONSE_RETURNED_ROWS } from '@sentry/conventions/attributes';
import type { Client, Scope, Span } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import {
  _INTERNAL_setSpanForScope,
  getDefaultCurrentScope,
  getDefaultIsolationScope,
  GLOBAL_OBJ,
  setAsyncContextStrategy,
} from '@sentry/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mysqlIntegration } from '../../src/integrations/mysql';
import { CHANNELS } from '../../src/orchestrion/channels';

interface TestStore {
  scope: Scope;
  isolationScope: Scope;
}

// `bindTracingChannelToSpan` only binds when a `getTracingChannelBinding` exists.
function installTestAsyncContextStrategy(): void {
  const asyncStorage = new AsyncLocalStorage<TestStore>();

  function getScopes(): TestStore {
    return asyncStorage.getStore() || { scope: getDefaultCurrentScope(), isolationScope: getDefaultIsolationScope() };
  }

  setAsyncContextStrategy({
    withScope: callback => {
      const scope = getScopes().scope.clone();
      const isolationScope = getScopes().isolationScope;
      return asyncStorage.run({ scope, isolationScope }, () => callback(scope));
    },
    withSetScope: (scope, callback) => {
      const isolationScope = getScopes().isolationScope;
      return asyncStorage.run({ scope, isolationScope }, () => callback(scope));
    },
    withIsolationScope: callback => {
      const scope = getScopes().scope;
      const isolationScope = getScopes().isolationScope.clone();
      return asyncStorage.run({ scope, isolationScope }, () => callback(isolationScope));
    },
    withSetIsolationScope: (isolationScope, callback) => {
      const scope = getScopes().scope;
      return asyncStorage.run({ scope, isolationScope }, () => callback(isolationScope));
    },
    getCurrentScope: () => getScopes().scope,
    getIsolationScope: () => getScopes().isolationScope,
    getTracingChannelBinding: () => ({
      asyncLocalStorage: asyncStorage,
      getStoreWithActiveSpan: span => {
        const scope = getScopes().scope.clone();
        const isolationScope = getScopes().isolationScope;
        _INTERNAL_setSpanForScope(scope, span);
        return { scope, isolationScope };
      },
    }),
  });
}

class OkPacket {
  public fieldCount = 0;
  public insertId = 0;
  public constructor(public affectedRows: number) {}
}

// A `Query` like the ones `pool.query()` passes to `Connection.query()`: it already has a callback, so
// mysql collects one result per statement on `_results` before it emits `'end'`.
class FakeQuery extends EventEmitter {
  public sql = 'SELECT * FROM users';
  public _results: unknown[] = [];
}

function runQuery(query: FakeQuery): void {
  tracingChannel(CHANNELS.MYSQL_QUERY).traceSync(() => query, {
    arguments: [query],
    self: { config: { host: 'localhost', port: 3306, database: 'db', user: 'root' } },
  });
}

describe('mysqlIntegration', () => {
  let span: Span;

  beforeAll(() => {
    installTestAsyncContextStrategy();
    GLOBAL_OBJ.__SENTRY_ORCHESTRION__ = { runtime: ['mysql'] };
    mysqlIntegration().setup?.({ on: () => () => undefined } as unknown as Client);
  });

  afterAll(() => {
    setAsyncContextStrategy(undefined);
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
  });

  beforeEach(() => {
    span = { end: vi.fn(), setStatus: vi.fn(), setAttribute: vi.fn(), setAttributes: vi.fn() } as unknown as Span;
    vi.spyOn(SentryCore, 'startInactiveSpan').mockReturnValue(span);
    vi.spyOn(SentryCore, 'getActiveSpan').mockReturnValue({} as Span);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('counts the rows a query collected', () => {
    const query = new FakeQuery();
    runQuery(query);
    query._results.push([{ id: 1 }, { id: 2 }]);
    query.emit('end');

    expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 2);
    expect(span.end).toHaveBeenCalled();
  });

  it('sums the rows of a multi-statement query', () => {
    const query = new FakeQuery();
    runQuery(query);
    query._results.push([{ id: 1 }, { id: 2 }], new OkPacket(3));
    query.emit('end');

    expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 2);
    expect(span.end).toHaveBeenCalled();
  });

  it('does not set returned rows for a streamed query, which collects no results', () => {
    const query = new FakeQuery();
    runQuery(query);
    query.emit('end');

    expect(span.setAttribute).not.toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, expect.anything());
    expect(span.end).toHaveBeenCalled();
  });

  it('does not set returned rows for a failed query', () => {
    const query = new FakeQuery();
    runQuery(query);
    query.emit('error', new Error('boom'));
    query.emit('end');

    expect(span.setAttribute).not.toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, expect.anything());
    expect(span.end).toHaveBeenCalledTimes(1);
  });
});
