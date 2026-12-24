import { AsyncLocalStorage } from 'node:async_hooks';
import { tracingChannel } from 'node:diagnostics_channel';
import {
  DB_NAMESPACE,
  DB_RESPONSE_RETURNED_ROWS,
  DB_SYSTEM_NAME,
  DB_USER,
  SERVER_ADDRESS,
  SERVER_PORT,
} from '@sentry/conventions/attributes';
import type { Client, Scope, Span } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import {
  _INTERNAL_setSpanForScope,
  getDefaultCurrentScope,
  getDefaultIsolationScope,
  GLOBAL_OBJ,
  setAsyncContextStrategy,
} from '@sentry/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { neonIntegration } from '../../src/integrations/neon';
import { CHANNELS } from '../../src/orchestrion/channels';

interface TestStore {
  scope: Scope;
  isolationScope: Scope;
}

// Same minimal async-context strategy as the pg tests: `bindTracingChannelToSpan` only binds
// when a `getTracingChannelBinding` exists.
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

function makeSpan(): Span {
  return { end: vi.fn(), setStatus: vi.fn(), setAttribute: vi.fn(), setAttributes: vi.fn() } as unknown as Span;
}

interface ChannelContext {
  arguments: unknown[];
  self?: unknown;
  result?: unknown;
}

const CONNECTION = { database: 'neondb', host: 'ep-x.aws.neon.tech', port: 5432, user: 'tim' };

describe('neonIntegration', () => {
  let startInactiveSpanSpy: MockInstance;
  let getActiveSpanSpy: MockInstance;
  let span: Span;

  beforeAll(() => {
    installTestAsyncContextStrategy();
    GLOBAL_OBJ.__SENTRY_ORCHESTRION__ = { runtime: ['@neondatabase/serverless'] };
    neonIntegration().setup?.({ on: () => () => undefined } as unknown as Client);
  });

  afterAll(() => {
    setAsyncContextStrategy(undefined);
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
  });

  beforeEach(() => {
    span = makeSpan();
    startInactiveSpanSpy = vi.spyOn(SentryCore, 'startInactiveSpan').mockReturnValue(span);
    getActiveSpanSpy = vi.spyOn(SentryCore, 'getActiveSpan').mockReturnValue({} as Span);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('websocket driver (`Client.prototype.query`)', () => {
    it('does not create a recording span without a parent span', async () => {
      getActiveSpanSpy.mockReturnValue(undefined);
      const ctx: ChannelContext = { arguments: ['SELECT 1'], self: { connectionParameters: CONNECTION } };

      await tracingChannel(CHANNELS.NEON_QUERY).tracePromise(async () => ({ rows: [] }), ctx);

      expect(startInactiveSpanSpy).toHaveBeenCalledWith(expect.objectContaining({ onlyIfParent: true }));
    });
  });

  describe('http driver (`neon()`)', () => {
    it('records `rowCount` of a `fullResults` query', async () => {
      const ctx: ChannelContext = { arguments: [{ query: 'SELECT 1', params: [] }, { fullResults: true }] };

      await tracingChannel(CHANNELS.NEON_HTTP_QUERY).tracePromise(
        async () => ({ rowCount: 3, rows: [], fields: [{ name: 'id' }] }),
        ctx,
      );

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 3);
    });

    it('records 0 for a `fullResults` write without `RETURNING`', async () => {
      const ctx: ChannelContext = { arguments: [{ query: 'DELETE FROM t', params: [] }, { fullResults: true }] };

      await tracingChannel(CHANNELS.NEON_HTTP_QUERY).tracePromise(
        async () => ({ command: 'DELETE', rowCount: 3, rows: [], fields: [] }),
        ctx,
      );

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 0);
    });

    it('sums the statement results of a `transaction()` batch', async () => {
      const ctx: ChannelContext = {
        arguments: [
          [
            { query: 'SELECT 1', params: [] },
            { query: 'SELECT 2', params: [] },
          ],
          [{}, { fullResults: true }],
        ],
      };

      await tracingChannel(CHANNELS.NEON_HTTP_QUERY).tracePromise(
        async () => [[{}], { rowCount: 4, rows: [], fields: [{ name: 'id' }] }],
        ctx,
      );

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 5);
    });

    it('sets error status and ends the span when the request rejects', async () => {
      const ctx: ChannelContext = { arguments: [{ query: 'SELECT 1', params: [] }] };

      await expect(
        tracingChannel(CHANNELS.NEON_HTTP_QUERY).tracePromise(async () => {
          throw new Error('boom');
        }, ctx),
      ).rejects.toThrow('boom');

      expect(span.setStatus).toHaveBeenCalledWith({ code: expect.anything(), message: 'boom' });
      expect(span.end).toHaveBeenCalledTimes(1);
    });

    it('adds the connection attributes once the connection string resolves inside the query', async () => {
      const ctx: ChannelContext = { arguments: [{ query: 'SELECT 1', params: [] }] };

      await tracingChannel(CHANNELS.NEON_HTTP_QUERY).tracePromise(async () => {
        // The resolver runs inside the query span's async context.
        getActiveSpanSpy.mockReturnValue(span);
        await tracingChannel(CHANNELS.NEON_RESOLVE_CONNECTION).tracePromise(
          async () => ({
            resolvedConnectionString: 'postgresql://tim:secret@ep-x.aws.neon.tech/neondb?application_name=x',
            resolvedURL: new URL('postgresql://tim:secret@ep-x.aws.neon.tech/neondb?application_name=x'),
          }),
          { arguments: ['postgresql://tim:secret@ep-x.aws.neon.tech/neondb'] },
        );
      }, ctx);

      // No port in the URL means the Postgres default, like pg's own connection parameters.
      expect(span.setAttributes).toHaveBeenCalledWith({
        [DB_SYSTEM_NAME]: 'postgresql',
        [DB_NAMESPACE]: 'neondb',
        [DB_USER]: 'tim',
        [SERVER_ADDRESS]: 'ep-x.aws.neon.tech',
        [SERVER_PORT]: 5432,
      });
    });

    it('leaves spans it did not start alone when the connection string resolves', async () => {
      const foreignSpan = makeSpan();
      getActiveSpanSpy.mockReturnValue(foreignSpan);

      await tracingChannel(CHANNELS.NEON_RESOLVE_CONNECTION).tracePromise(
        async () => ({ resolvedURL: new URL('postgresql://tim:secret@ep-x.aws.neon.tech/neondb') }),
        { arguments: [] },
      );

      expect(foreignSpan.setAttributes).not.toHaveBeenCalled();
    });
  });
});
