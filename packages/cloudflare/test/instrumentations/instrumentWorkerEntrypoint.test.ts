import type { ExecutionContext } from '@cloudflare/workers-types';
import type { Event } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInstrumented } from '../../src/instrument';
import {
  instrumentWorkerEntrypoint,
  type WorkerEntrypointConstructor,
} from '../../src/instrumentations/instrumentWorkerEntrypoint';
import { resetSdk } from '../testUtils';

function createMockExecutionContext(): ExecutionContext {
  return {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
    props: {},
  };
}

class WorkerEntrypoint {}

describe('instrumentWorkerEntrypoint', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetSdk();
  });

  it('Generic functionality', () => {
    const options = vi.fn().mockReturnValue({});
    const instrumented = instrumentWorkerEntrypoint(options, vi.fn());
    expect(instrumented).toBeTypeOf('function');
    expect(() => Reflect.construct(instrumented, [])).not.toThrow();
    expect(options).toHaveBeenCalledOnce();
  });

  it('Instruments sync prototype methods and defines implementation in the object', () => {
    const TestClass = class extends WorkerEntrypoint {
      method() {
        return 'sync-result';
      }
    };
    const obj = Reflect.construct(
      instrumentWorkerEntrypoint(vi.fn().mockReturnValue({}), TestClass as unknown as WorkerEntrypointConstructor),
      [],
    );
    expect(obj.method).toBe(obj.method);

    const result = obj.method();
    expect(result).not.toBeInstanceOf(Promise);
    expect(result).toEqual('sync-result');
  });

  it('Instruments async prototype methods and returns a promise', async () => {
    const TestClass = class extends WorkerEntrypoint {
      async asyncMethod() {
        return 'async-result';
      }
    };
    const obj = Reflect.construct(
      instrumentWorkerEntrypoint(vi.fn().mockReturnValue({}), TestClass as unknown as WorkerEntrypointConstructor),
      [],
    );
    expect(obj.asyncMethod).toBe(obj.asyncMethod);

    const result = obj.asyncMethod();
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toBe('async-result');
  });

  it('Calls options callback per instance with env', () => {
    const mockContext = createMockExecutionContext();
    const mockEnv1: Record<string, unknown> = { SENTRY_DSN: 'dsn1' };
    const mockEnv2: Record<string, unknown> = { SENTRY_DSN: 'dsn2' };
    const options = vi.fn().mockReturnValueOnce({ dsn: 'dsn1' }).mockReturnValueOnce({ dsn: 'dsn2' });
    const TestClass = class extends WorkerEntrypoint {
      fetch() {
        return new Response('ok');
      }
    };
    const instrumented = instrumentWorkerEntrypoint(options, TestClass as unknown as WorkerEntrypointConstructor);

    Reflect.construct(instrumented, [mockContext, mockEnv1]);
    Reflect.construct(instrumented, [mockContext, mockEnv2]);

    expect(options).toHaveBeenCalledWith(mockEnv1);
    expect(options).toHaveBeenCalledWith(mockEnv2);
  });

  it('Instruments fetch, scheduled, queue, tail handler methods', async () => {
    const TestClass = class extends WorkerEntrypoint {
      fetch(_request: Request) {
        return new Response('ok');
      }
      scheduled() {}
      queue() {}
      tail() {}
    };
    const mockContext = createMockExecutionContext();
    const instrumented = instrumentWorkerEntrypoint(
      vi.fn().mockReturnValue({}),
      TestClass as unknown as WorkerEntrypointConstructor,
    );
    const obj = Reflect.construct(instrumented, [mockContext, {}]);

    expect(typeof obj.fetch).toBe('function');
    expect(typeof obj.scheduled).toBe('function');
    expect(typeof obj.queue).toBe('function');
    expect(typeof obj.tail).toBe('function');

    const response = await obj.fetch(new Request('https://example.com'));
    expect(response).toBeInstanceOf(Response);
    expect(await response.text()).toBe('ok');
  });

  it('captures and re-throws errors thrown by the trace method', async () => {
    const captureExceptionSpy = vi.spyOn(SentryCore, 'captureException');
    const error = new Error('test');
    const TestClass = class extends WorkerEntrypoint {
      trace() {
        throw error;
      }
    };
    const obj = Reflect.construct(
      instrumentWorkerEntrypoint(vi.fn().mockReturnValue({}), TestClass as unknown as WorkerEntrypointConstructor),
      [createMockExecutionContext(), {}],
    );

    await expect(obj.trace([])).rejects.toBe(error);
    expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
    expect(captureExceptionSpy).toHaveBeenLastCalledWith(error, {
      mechanism: { handled: false, type: 'auto.faas.cloudflare.trace' },
    });
  });

  it('captures and re-throws errors thrown by the event handler that tailStream returns', async () => {
    const captureExceptionSpy = vi.spyOn(SentryCore, 'captureException');
    const error = new Error('test');
    const TestClass = class extends WorkerEntrypoint {
      tailStream() {
        return () => {
          throw error;
        };
      }
    };
    const obj = Reflect.construct(
      instrumentWorkerEntrypoint(vi.fn().mockReturnValue({}), TestClass as unknown as WorkerEntrypointConstructor),
      [createMockExecutionContext(), {}],
    );

    const eventHandler = await obj.tailStream({});
    await expect(eventHandler({})).rejects.toBe(error);
    expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
    expect(captureExceptionSpy).toHaveBeenLastCalledWith(error, {
      mechanism: { handled: false, type: 'auto.faas.cloudflare.tail_stream' },
    });
  });

  it('Does not instrument ctx and env properties', () => {
    const mockContext = createMockExecutionContext();
    const mockEnv = {};
    const TestClass = class extends WorkerEntrypoint {
      ctx = {};
      env = {};
    };
    const instrumented = instrumentWorkerEntrypoint(
      vi.fn().mockReturnValue({}),
      TestClass as unknown as WorkerEntrypointConstructor,
    );
    const obj = Reflect.construct(instrumented, [mockContext, mockEnv]);

    expect(getInstrumented(obj.ctx)).toBeFalsy();
    expect(getInstrumented(obj.env)).toBeFalsy();
  });

  it('Overrides obj.ctx with instrumented context so user code using this.ctx.waitUntil works', async () => {
    const mockContext = createMockExecutionContext();
    const mockEnv = {};
    const TestClass = class extends WorkerEntrypoint {
      ctx = createMockExecutionContext();
      env = {};
      fetch() {
        this.ctx.waitUntil(Promise.resolve());
        return new Response('ok');
      }
    };
    const instrumented = instrumentWorkerEntrypoint(
      vi.fn().mockReturnValue({}),
      TestClass as unknown as WorkerEntrypointConstructor,
    );
    const obj = Reflect.construct(instrumented, [mockContext, mockEnv]);

    expect(obj.ctx).not.toBe(mockContext);
    expect(typeof obj.ctx.waitUntil).toBe('function');
    const response = await obj.fetch(new Request('https://example.com'));
    expect(response).toBeInstanceOf(Response);
    expect(mockContext.waitUntil).toHaveBeenCalled();
  });

  it('Uses instrumentContext so context passed to handlers has overridable waitUntil', () => {
    const rawCtx = createMockExecutionContext();
    const TestClass = class extends WorkerEntrypoint {
      ctx = {};
      env = {};
      fetch() {
        return new Response('ok');
      }
    };
    const instrumented = instrumentWorkerEntrypoint(
      vi.fn().mockReturnValue({}),
      TestClass as unknown as WorkerEntrypointConstructor,
    );
    const obj = Reflect.construct(instrumented, [rawCtx, {}]);

    expect(obj.ctx).toBeDefined();
    expect(obj.ctx).not.toBe(rawCtx);
    expect(obj.__SENTRY_CONTEXT__).toBeDefined();
    expect(obj.__SENTRY_CONTEXT__).not.toBe(rawCtx);
    expect(obj.__SENTRY_CONTEXT__).toBe(obj.ctx);
  });

  it('Calls setAsyncLocalStorageAsyncContextStrategy outside Proxy (at instrumentation time), not inside construct', async () => {
    const asyncModule = await import('@sentry/server-utils/no-diagnostic-channels');
    const setStrategy = vi.spyOn(asyncModule, 'setAsyncLocalStorageAsyncContextStrategy');
    const mockContext = createMockExecutionContext();
    const TestClass = class extends WorkerEntrypoint {
      fetch() {
        return new Response('ok');
      }
    };

    const instrumented = instrumentWorkerEntrypoint(
      vi.fn().mockReturnValue({}),
      TestClass as unknown as WorkerEntrypointConstructor,
    );
    expect(setStrategy).toHaveBeenCalledTimes(1);

    Reflect.construct(instrumented, [mockContext, {}]);
    Reflect.construct(instrumented, [mockContext, {}]);
    expect(setStrategy).toHaveBeenCalledTimes(1);
    setStrategy.mockRestore();
  });

  it('flush performs after all waitUntil promises are finished', async () => {
    let testClientFlushCount = 0;
    let testClient: SentryCore.Client | undefined;

    vi.spyOn(SentryCore.Client.prototype, 'flush').mockImplementation(function (this: SentryCore.Client) {
      if (this === testClient) {
        testClientFlushCount++;
      }
      return Promise.resolve(true);
    });

    let resolveWaitUntil!: () => void;
    const deferred = new Promise<void>(res => {
      resolveWaitUntil = res;
    });

    const waitUntil = vi.fn();
    const TestClass = vi.fn(function (context: ExecutionContext) {
      return {
        fetch: () => {
          // The client is created per request, on the scope forked for that request, so it is only
          // reachable from inside the handler.
          testClient = SentryCore.getClient();
          context.waitUntil(deferred);
          return new Response('test');
        },
      };
    });
    const instrumented = instrumentWorkerEntrypoint(vi.fn(), TestClass as unknown as WorkerEntrypointConstructor);
    const context = { ...createMockExecutionContext(), waitUntil };
    const worker = Reflect.construct(instrumented, [context, {}]);

    const responsePromise = worker.fetch(new Request('https://example.com'));

    const response = await responsePromise;
    await response.text();

    expect(waitUntil).toHaveBeenCalled();

    resolveWaitUntil();
    await Promise.all(waitUntil.mock.calls.map(([p]) => p));

    expect(testClientFlushCount).toBe(1);
  });

  describe('custom RPC methods', () => {
    it('binds non-RPC methods and getters to the original instance', () => {
      class TestClass extends WorkerEntrypoint {
        #value = 'value';

        ownMethod = function ownMethod(this: TestClass) {
          return this.#value;
        };

        get value() {
          return this.#value;
        }
      }
      const obj = Reflect.construct(
        instrumentWorkerEntrypoint(() => ({}), TestClass as unknown as WorkerEntrypointConstructor),
        [createMockExecutionContext(), {}],
      );

      expect(obj.ownMethod).toBe(obj.ownMethod);
      expect(obj.ownMethod()).toBe('value');
      expect(obj.value).toBe('value');
      expect(obj.toString()).toBe('[object Object]');
      expect(obj.ownMethod.name).toBe('ownMethod');

      const other = { value: true };
      expect(obj.hasOwnProperty.call(other, 'value')).toBe(true);
    });

    it('handles method replacement and frozen own methods', () => {
      const frozenMethod = () => 'frozen';
      class TestClass extends WorkerEntrypoint {
        method() {
          return 'first';
        }
      }
      const obj = Reflect.construct(
        instrumentWorkerEntrypoint(() => ({}), TestClass as unknown as WorkerEntrypointConstructor),
        [createMockExecutionContext(), {}],
      );
      Object.defineProperty(obj, 'frozenMethod', {
        configurable: false,
        value: frozenMethod,
        writable: false,
      });

      expect(obj.method()).toBe('first');
      TestClass.prototype.method = () => 'second';
      expect(obj.method()).toBe('second');
      expect(obj.frozenMethod).toBe(frozenMethod);
    });

    it('preserves `this` for custom RPC methods when RPC trace propagation is enabled', () => {
      class TestClass extends WorkerEntrypoint {
        #value = 'secret';

        readValue() {
          return this.#value;
        }
      }
      const obj = Reflect.construct(
        instrumentWorkerEntrypoint(() => ({}), TestClass as unknown as WorkerEntrypointConstructor),
        [createMockExecutionContext(), {}],
      );

      // No propagated trace metadata takes the error-capture-only path.
      expect(obj.readValue()).toBe('secret');

      // Propagated trace metadata takes the traced (span-creating) path.
      const rpcMeta = { __sentry_rpc_meta__: { 'sentry-trace': 'trace-data' } };
      expect(obj.readValue(rpcMeta)).toBe('secret');
    });

    it('strips RPC metadata without any propagation option', () => {
      const rpcMeta = { __sentry_rpc_meta__: { 'sentry-trace': 'trace-data' } };
      const TestClass = class extends WorkerEntrypoint {
        inspect(...args: unknown[]) {
          return args;
        }
      };
      const obj = Reflect.construct(
        instrumentWorkerEntrypoint(() => ({}), TestClass as unknown as WorkerEntrypointConstructor),
        [createMockExecutionContext(), {}],
      );

      expect(obj.inspect).toBe(obj.inspect);
      expect(obj.inspect(rpcMeta)).toEqual([]);
    });

    it('strips RPC metadata when the method is read from the class prototype', () => {
      const rpcMeta = { __sentry_rpc_meta__: { 'sentry-trace': 'trace-data' } };
      const TestClass = class extends WorkerEntrypoint {
        inspect(...args: unknown[]) {
          return args;
        }
      };
      const Instrumented = instrumentWorkerEntrypoint(() => ({}), TestClass as unknown as WorkerEntrypointConstructor);
      const obj = Reflect.construct(Instrumented, [createMockExecutionContext(), {}]);

      const inspect = Reflect.get(Instrumented.prototype, 'inspect', obj).bind(obj);

      expect(inspect('order-42', rpcMeta)).toEqual(['order-42']);
    });

    it('keeps private fields when the method is read from the class prototype', () => {
      class TestClass extends WorkerEntrypoint {
        #value = 'secret';

        readValue() {
          return this.#value;
        }
      }
      const Instrumented = instrumentWorkerEntrypoint(() => ({}), TestClass as unknown as WorkerEntrypointConstructor);
      const obj = Reflect.construct(Instrumented, [createMockExecutionContext(), {}]);

      const readValue = Reflect.get(Instrumented.prototype, 'readValue', obj).bind(obj);

      expect(readValue({ __sentry_rpc_meta__: { 'sentry-trace': 'trace-data' } })).toBe('secret');
    });

    it('starts an RPC span when the method is read from the class prototype', () => {
      const startSpanSpy = vi.spyOn(SentryCore, 'startSpan');
      const TestClass = class extends WorkerEntrypoint {
        greet(name: string) {
          return `hello ${name}`;
        }
      };
      const Instrumented = instrumentWorkerEntrypoint(() => ({}), TestClass as unknown as WorkerEntrypointConstructor);
      const obj = Reflect.construct(Instrumented, [createMockExecutionContext(), {}]);

      const greet = Reflect.get(Instrumented.prototype, 'greet', obj).bind(obj);
      greet('docs', { __sentry_rpc_meta__: { 'sentry-trace': '12312012123120121231201212312012-1121201211212012-1' } });

      expect(startSpanSpy).toHaveBeenCalledTimes(1);
      expect(startSpanSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'greet',
          attributes: expect.objectContaining({
            [SentryCore.SEMANTIC_ATTRIBUTE_SENTRY_OP]: 'rpc',
            [SentryCore.SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN]: 'auto.faas.cloudflare.worker_entrypoint',
          }),
        }),
        expect.any(Function),
      );
    });

    it('flushes repeated calls on the same instance', async () => {
      const events: Event[] = [];
      const waits: Promise<unknown>[] = [];
      const context = createMockExecutionContext();
      context.waitUntil = vi.fn(promise => {
        waits.push(promise);
      });
      const TestClass = class extends WorkerEntrypoint {
        async get(value: string) {
          SentryCore.captureMessage(value);
          return value;
        }
      };
      const obj = Reflect.construct(
        instrumentWorkerEntrypoint(
          () => ({
            dsn: 'https://public@dsn.ingest.sentry.io/1337',
            beforeSend(event) {
              events.push(event);
              return null;
            },
          }),
          TestClass as unknown as WorkerEntrypointConstructor,
        ),
        [context, {}],
      );

      await expect(obj.get('first call')).resolves.toBe('first call');
      await Promise.all(waits.splice(0));
      await expect(obj.get('second call')).resolves.toBe('second call');
      await Promise.all(waits);

      expect(events.map(event => event.message)).toEqual(['first call', 'second call']);
    });

    it('does not create a second invocation for direct calls from RPC or lifecycle methods', async () => {
      const events: Event[] = [];
      const waits: Promise<unknown>[] = [];
      const context = createMockExecutionContext();
      context.waitUntil = vi.fn(promise => {
        waits.push(promise);
      });
      const TestClass = class extends WorkerEntrypoint {
        async outer() {
          return this.inner();
        }

        async fetch() {
          return this.inner();
        }

        async inner(): Promise<never> {
          throw new Error('inner failure');
        }
      };
      const obj = Reflect.construct(
        instrumentWorkerEntrypoint(
          () => ({
            dsn: 'https://public@dsn.ingest.sentry.io/1337',
            beforeSend(event) {
              events.push(event);
              return null;
            },
          }),
          TestClass as unknown as WorkerEntrypointConstructor,
        ),
        [context, {}],
      );

      await expect(obj.outer()).rejects.toThrow('inner failure');
      await Promise.all(waits.splice(0));
      expect(events).toHaveLength(1);

      await expect(obj.fetch(new Request('https://example.com'))).rejects.toThrow('inner failure');
      await Promise.all(waits);
      expect(events).toHaveLength(2);
    });

    it('shares the isolation scope with directly called instrumented methods', async () => {
      const events: Event[] = [];
      const waits: Promise<unknown>[] = [];
      const context = createMockExecutionContext();
      context.waitUntil = vi.fn(promise => {
        waits.push(promise);
      });
      const TestClass = class extends WorkerEntrypoint {
        async outer() {
          SentryCore.setTag('outer_tag', 'from-outer');

          await this.inner();

          SentryCore.captureMessage('outer message');
        }

        async inner() {
          SentryCore.setTag('inner_tag', 'from-inner');
          SentryCore.setUser({ id: 'user-from-inner' });
        }
      };
      const obj = Reflect.construct(
        instrumentWorkerEntrypoint(
          () => ({
            dsn: 'https://public@dsn.ingest.sentry.io/1337',
            beforeSend(event) {
              events.push(event);
              return null;
            },
          }),
          TestClass as unknown as WorkerEntrypointConstructor,
        ),
        [context, {}],
      );

      await obj.outer();
      await Promise.all(waits);

      // `inner` is instrumented too, but it is reached from within `outer`'s invocation, so it must
      // write to the scope `outer` already opened rather than fork one of its own.
      expect(events[0]?.tags).toEqual(expect.objectContaining({ outer_tag: 'from-outer', inner_tag: 'from-inner' }));
      expect(events[0]?.user).toEqual({ id: 'user-from-inner' });
    });

    it('does not leak isolation scope data between consecutive invocations', async () => {
      const events: Event[] = [];
      const waits: Promise<unknown>[] = [];
      const context = createMockExecutionContext();
      context.waitUntil = vi.fn(promise => {
        waits.push(promise);
      });
      const TestClass = class extends WorkerEntrypoint {
        async seed() {
          SentryCore.setTag('seeded_tag', 'from-seeding-invocation');
          SentryCore.setUser({ id: 'user-from-seeding-invocation' });
          SentryCore.captureMessage('seed');
        }

        async probe() {
          SentryCore.captureMessage('probe');
        }
      };
      const obj = Reflect.construct(
        instrumentWorkerEntrypoint(
          () => ({
            dsn: 'https://public@dsn.ingest.sentry.io/1337',
            beforeSend(event) {
              events.push(event);
              return null;
            },
          }),
          TestClass as unknown as WorkerEntrypointConstructor,
        ),
        [context, {}],
      );

      await obj.seed();
      await Promise.all(waits.splice(0));
      await obj.probe();
      await Promise.all(waits);

      // Guards the probe assertions against passing vacuously.
      expect(events[0]?.tags).toEqual(expect.objectContaining({ seeded_tag: 'from-seeding-invocation' }));
      expect(events[0]?.user).toEqual({ id: 'user-from-seeding-invocation' });

      expect(events[1]?.message).toBe('probe');
      expect(events[1]?.tags?.seeded_tag).toBeUndefined();
      expect(events[1]?.user).toBeUndefined();
    });

    it('only excludes WorkerEntrypoint lifecycle methods from RPC instrumentation', async () => {
      const initAndBind = vi.spyOn(SentryCore, 'initAndBind');
      const TestClass = class extends WorkerEntrypoint {
        alarm() {}

        fetch() {
          return new Response('ok');
        }

        tailStream() {}

        test() {}

        trace() {}

        webSocketMessage() {}
      };
      // A per-invocation client makes every instrumented method call visible as its own init.
      const obj = Reflect.construct(
        instrumentWorkerEntrypoint(() => ({ cacheClient: false }), TestClass as unknown as WorkerEntrypointConstructor),
        [createMockExecutionContext(), {}],
      );

      const response = await obj.fetch(new Request('https://example.com'));
      await response.text();
      obj.tailStream();
      obj.test();
      obj.trace();
      await obj.alarm();
      await obj.webSocketMessage();

      expect(initAndBind).toHaveBeenCalledTimes(5);
    });

    describe('with a Cloudflare trace', () => {
      const CLOUDFLARE_TRACE_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
      const CLOUDFLARE_SPAN_ID = 'b1c2d3e4f5a60718';
      const INCOMING_TRACE_ID = '12312012123120121231201212312012';
      const INCOMING_SPAN_ID = '1121201211212012';
      const CLOUDFLARE_TRACING = {
        getActiveSpan: () => ({
          isTraced: true,
          spanContext: () => ({ traceId: CLOUDFLARE_TRACE_ID, spanId: CLOUDFLARE_SPAN_ID, traceFlags: 1 }),
        }),
      };

      it('attaches errors of RPC calls without RPC metadata to the Cloudflare trace', async () => {
        const events: Event[] = [];
        const waits: Promise<unknown>[] = [];
        const context = { ...createMockExecutionContext(), tracing: CLOUDFLARE_TRACING } as unknown as ExecutionContext;
        context.waitUntil = vi.fn(promise => {
          waits.push(promise);
        });
        const TestClass = class extends WorkerEntrypoint {
          async fail(): Promise<never> {
            throw new Error('rpc failure');
          }
        };
        const obj = Reflect.construct(
          instrumentWorkerEntrypoint(
            () => ({
              dsn: 'https://public@dsn.ingest.sentry.io/1337',
              beforeSend(event) {
                events.push(event);
                return null;
              },
            }),
            TestClass as unknown as WorkerEntrypointConstructor,
          ),
          [context, {}],
        );

        await expect(obj.fail()).rejects.toThrow('rpc failure');
        await Promise.all(waits);

        expect(events).toHaveLength(1);
        expect(events[0]?.contexts?.trace?.trace_id).toBe(CLOUDFLARE_TRACE_ID);
        expect(events[0]?.contexts?.trace?.parent_span_id).toBe(CLOUDFLARE_SPAN_ID);
      });

      it('does not make the RPC span a child of the Cloudflare span when tracing is set up', () => {
        let rpcSpan: ReturnType<typeof SentryCore.spanToJSON> | undefined;
        const TestClass = class extends WorkerEntrypoint {
          read() {
            rpcSpan = SentryCore.spanToJSON(SentryCore.getActiveSpan()!);
          }
        };
        const obj = Reflect.construct(
          instrumentWorkerEntrypoint(
            () => ({ dsn: 'https://public@o1.ingest.sentry.io/1337', tracesSampleRate: 1 }),
            TestClass as unknown as WorkerEntrypointConstructor,
          ),
          [{ ...createMockExecutionContext(), tracing: CLOUDFLARE_TRACING }, {}],
        );

        obj.read({
          __sentry_rpc_meta__: {
            'sentry-trace': `${INCOMING_TRACE_ID}-${INCOMING_SPAN_ID}-1`,
            baggage: `sentry-trace_id=${INCOMING_TRACE_ID},sentry-org_id=2`,
          },
        });

        expect(rpcSpan?.trace_id).not.toBe(CLOUDFLARE_TRACE_ID);
        expect(rpcSpan?.trace_id).not.toBe(INCOMING_TRACE_ID);
        expect(rpcSpan?.parent_span_id).toBeUndefined();
      });

      it('prefers the Sentry trace of the RPC metadata', () => {
        let rpcSpan: ReturnType<typeof SentryCore.spanToJSON> | undefined;
        const TestClass = class extends WorkerEntrypoint {
          read() {
            rpcSpan = SentryCore.spanToJSON(SentryCore.getActiveSpan()!);
          }
        };
        const obj = Reflect.construct(
          instrumentWorkerEntrypoint(
            () => ({ dsn: 'https://public@o1.ingest.sentry.io/1337', tracesSampleRate: 1 }),
            TestClass as unknown as WorkerEntrypointConstructor,
          ),
          [{ ...createMockExecutionContext(), tracing: CLOUDFLARE_TRACING }, {}],
        );

        obj.read({ __sentry_rpc_meta__: { 'sentry-trace': `${INCOMING_TRACE_ID}-${INCOMING_SPAN_ID}-1` } });

        expect(rpcSpan?.trace_id).toBe(INCOMING_TRACE_ID);
        expect(rpcSpan?.parent_span_id).toBe(INCOMING_SPAN_ID);
      });
    });
  });

  describe('env instrumentation', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('passes instrumented env to the constructor when rpcTracePropagationBindings matches', () => {
      const mockContext = createMockExecutionContext();
      const doNamespace = {
        idFromName: vi.fn(),
        idFromString: vi.fn(),
        get: vi.fn(),
        newUniqueId: vi.fn(),
      };
      const mockEnv = { COUNTER: doNamespace, SENTRY_DSN: 'dsn' };

      let constructorEnv: unknown;
      const TestClass = class extends WorkerEntrypoint {
        constructor(ctx: ExecutionContext, env: typeof mockEnv) {
          super();
          constructorEnv = env;
        }
        fetch() {
          return new Response('ok');
        }
      };

      const instrumented = instrumentWorkerEntrypoint(
        () => ({ rpcTracePropagationBindings: [/.*/] }),
        TestClass as unknown as WorkerEntrypointConstructor,
      );
      Reflect.construct(instrumented, [mockContext, mockEnv]);

      expect(constructorEnv).not.toBe(mockEnv);
    });

    it('exposes instrumented DurableObjectNamespace via this.env when rpcTracePropagationBindings matches', async () => {
      vi.spyOn(SentryCore, 'getTraceData').mockReturnValue({
        'sentry-trace': '12345678901234567890123456789012-1234567890123456-1',
        baggage: 'sentry-environment=production',
      });

      const mockContext = createMockExecutionContext();
      const rpcMethod = vi.fn().mockReturnValue('result');
      const mockStub = {
        id: { toString: () => 'stub-id' },
        fetch: vi.fn(),
        myRpcMethod: rpcMethod,
      };
      const doNamespace = {
        idFromName: vi.fn().mockReturnValue({ toString: () => 'id-1' }),
        idFromString: vi.fn(),
        get: vi.fn().mockReturnValue(mockStub),
        newUniqueId: vi.fn(),
      };
      const mockEnv = { COUNTER: doNamespace };

      const TestClass = class extends WorkerEntrypoint {
        env = {} as typeof mockEnv;
        fetch() {
          const stub = this.env.COUNTER.get(this.env.COUNTER.idFromName('test'));
          (stub as any).myRpcMethod('arg1');
          return new Response('ok');
        }
      };

      const instrumented = instrumentWorkerEntrypoint(
        () => ({ rpcTracePropagationBindings: [/.*/] }),
        TestClass as unknown as WorkerEntrypointConstructor,
      );
      const obj = Reflect.construct(instrumented, [mockContext, mockEnv]);
      await obj.fetch(new Request('https://example.com'));

      expect(rpcMethod).toHaveBeenCalledWith('arg1', {
        __sentry_rpc_meta__: {
          'sentry-trace': '12345678901234567890123456789012-1234567890123456-1',
          baggage: 'sentry-environment=production',
        },
      });
    });

    it('returns original DurableObjectNamespace via this.env when rpcTracePropagationBindings is empty', async () => {
      vi.spyOn(SentryCore, 'getTraceData').mockReturnValue({
        'sentry-trace': '12345678901234567890123456789012-1234567890123456-1',
        baggage: 'sentry-environment=production',
      });

      const mockContext = createMockExecutionContext();
      const rpcMethod = vi.fn().mockReturnValue('result');
      const mockStub = {
        id: { toString: () => 'stub-id' },
        fetch: vi.fn(),
        myRpcMethod: rpcMethod,
      };
      const doNamespace = {
        idFromName: vi.fn().mockReturnValue({ toString: () => 'id-1' }),
        idFromString: vi.fn(),
        get: vi.fn().mockReturnValue(mockStub),
        newUniqueId: vi.fn(),
      };
      const mockEnv = { COUNTER: doNamespace };

      const TestClass = class extends WorkerEntrypoint {
        env = {} as typeof mockEnv;
        fetch() {
          const stub = this.env.COUNTER.get(this.env.COUNTER.idFromName('test'));
          (stub as any).myRpcMethod('arg1');
          return new Response('ok');
        }
      };

      const instrumented = instrumentWorkerEntrypoint(() => ({}), TestClass as unknown as WorkerEntrypointConstructor);
      const obj = Reflect.construct(instrumented, [mockContext, mockEnv]);
      await obj.fetch(new Request('https://example.com'));

      expect(rpcMethod).toHaveBeenCalledWith('arg1');
    });

    it('injects Sentry RPC meta into JSRPC calls via this.env when rpcTracePropagationBindings matches', async () => {
      vi.spyOn(SentryCore, 'getTraceData').mockReturnValue({
        'sentry-trace': '12345678901234567890123456789012-1234567890123456-1',
        baggage: 'sentry-environment=production',
      });

      const mockContext = createMockExecutionContext();
      const rpcMethod = vi.fn().mockReturnValue('result');
      const jsrpcProxy = new Proxy(
        { fetch: vi.fn(), myRpcMethod: rpcMethod },
        {
          get(target, prop) {
            if (prop in target) {
              return Reflect.get(target, prop);
            }
            return () => {};
          },
        },
      );
      const mockEnv = { SERVICE: jsrpcProxy };

      const TestClass = class extends WorkerEntrypoint {
        env = {} as typeof mockEnv;
        fetch() {
          (this.env.SERVICE as any).myRpcMethod('arg1', 42);
          return new Response('ok');
        }
      };

      const instrumented = instrumentWorkerEntrypoint(
        () => ({ rpcTracePropagationBindings: [/.*/] }),
        TestClass as unknown as WorkerEntrypointConstructor,
      );
      const obj = Reflect.construct(instrumented, [mockContext, mockEnv]);
      await obj.fetch(new Request('https://example.com'));

      expect(rpcMethod).toHaveBeenCalledWith('arg1', 42, {
        __sentry_rpc_meta__: {
          'sentry-trace': '12345678901234567890123456789012-1234567890123456-1',
          baggage: 'sentry-environment=production',
        },
      });
    });

    it('does not inject Sentry RPC meta into JSRPC calls via this.env when rpcTracePropagationBindings is empty', async () => {
      vi.spyOn(SentryCore, 'getTraceData').mockReturnValue({
        'sentry-trace': '12345678901234567890123456789012-1234567890123456-1',
        baggage: 'sentry-environment=production',
      });

      const mockContext = createMockExecutionContext();
      const rpcMethod = vi.fn().mockReturnValue('result');
      const jsrpcProxy = new Proxy(
        { fetch: vi.fn(), myRpcMethod: rpcMethod },
        {
          get(target, prop) {
            if (prop in target) {
              return Reflect.get(target, prop);
            }
            return () => {};
          },
        },
      );
      const mockEnv = { SERVICE: jsrpcProxy };

      const TestClass = class extends WorkerEntrypoint {
        env = {} as typeof mockEnv;
        fetch() {
          (this.env.SERVICE as any).myRpcMethod('arg1', 42);
          return new Response('ok');
        }
      };

      const instrumented = instrumentWorkerEntrypoint(() => ({}), TestClass as unknown as WorkerEntrypointConstructor);
      const obj = Reflect.construct(instrumented, [mockContext, mockEnv]);
      await obj.fetch(new Request('https://example.com'));

      expect(rpcMethod).toHaveBeenCalledWith('arg1', 42);
    });

    it('caches instrumented bindings across multiple accesses via this.env', async () => {
      const mockContext = createMockExecutionContext();
      const doNamespace = {
        idFromName: vi.fn(),
        idFromString: vi.fn(),
        get: vi.fn(),
        newUniqueId: vi.fn(),
      };
      const mockEnv = { COUNTER: doNamespace };

      let firstAccess: unknown;
      let secondAccess: unknown;
      const TestClass = class extends WorkerEntrypoint {
        env = {} as typeof mockEnv;
        fetch() {
          firstAccess = this.env.COUNTER;
          secondAccess = this.env.COUNTER;
          return new Response('ok');
        }
      };

      const instrumented = instrumentWorkerEntrypoint(
        () => ({ rpcTracePropagationBindings: [/.*/] }),
        TestClass as unknown as WorkerEntrypointConstructor,
      );
      const obj = Reflect.construct(instrumented, [mockContext, mockEnv]);
      await obj.fetch(new Request('https://example.com'));

      expect(firstAccess).toBe(secondAccess);
    });

    it('primitive env values are returned unchanged', async () => {
      const mockContext = createMockExecutionContext();
      const mockEnv = { SENTRY_DSN: 'https://key@sentry.io/123', PORT: 8080, DEBUG: true };

      let capturedDsn: unknown;
      let capturedPort: unknown;
      let capturedDebug: unknown;
      const TestClass = class extends WorkerEntrypoint {
        env = {} as typeof mockEnv;
        fetch() {
          capturedDsn = this.env.SENTRY_DSN;
          capturedPort = this.env.PORT;
          capturedDebug = this.env.DEBUG;
          return new Response('ok');
        }
      };

      const instrumented = instrumentWorkerEntrypoint(
        () => ({ rpcTracePropagationBindings: [/.*/] }),
        TestClass as unknown as WorkerEntrypointConstructor,
      );
      const obj = Reflect.construct(instrumented, [mockContext, mockEnv]);
      await obj.fetch(new Request('https://example.com'));

      expect(capturedDsn).toBe('https://key@sentry.io/123');
      expect(capturedPort).toBe(8080);
      expect(capturedDebug).toBe(true);
    });
  });
});
