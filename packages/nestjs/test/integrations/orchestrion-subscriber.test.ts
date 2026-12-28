import 'reflect-metadata';
import { AsyncLocalStorage } from 'node:async_hooks';
import { tracingChannel } from 'node:diagnostics_channel';
import { HTTP_REQUEST_METHOD, HTTP_ROUTE, SENTRY_OP, SENTRY_SEGMENT_NAME_SOURCE } from '@sentry/conventions/attributes';
import { HTTP_SERVER } from '@sentry/conventions/op';
import type { Scope, Span } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import {
  _INTERNAL_setSpanForScope,
  Client,
  createTransport,
  getActiveSpan,
  getClient,
  getDefaultCurrentScope,
  getDefaultIsolationScope,
  initAndBind,
  resolvedSyncPromise,
  setAsyncContextStrategy,
  spanToJSON,
  startSpan,
  withIsolationScope,
} from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrchestrionChannelContext } from '@sentry/server-utils';
import { nestjsChannels as CHANNELS } from '@sentry/server-utils/orchestrion/config';
import { SentryTraced } from '../../src/decorators';
import { nestIntegration } from '../../src/integrations/nest';
import { setInstanceDiscoveryOptions } from '../../src/integrations/instance-discovery';
import { subscribeToNestChannels } from '../../src/integrations/orchestrion-subscriber';

// Mirrors harness in `tracing-channel.test.ts`: `bindTracingChannelToSpan`
// only creates/ends spans when an async-context binding is available, so the
// strategy below must be installed for the subscriber to do anything.
interface TestStore {
  scope: Scope;
  isolationScope: Scope;
}

class TestClient extends Client<any> {
  public eventFromException(): PromiseLike<any> {
    return resolvedSyncPromise({});
  }

  public eventFromMessage(): PromiseLike<any> {
    return resolvedSyncPromise({});
  }
}

function initTestClient(traceLifecycle?: 'stream' | 'static'): void {
  //@ts-expect-error - just a mock for the test, this is fine
  initAndBind(TestClient, {
    dsn: 'https://username@domain/123',
    integrations: [],
    sendClientReports: false,
    stackParser: () => [],
    tracesSampleRate: 1,
    traceLifecycle,
    transport: () => createTransport({ recordDroppedEvent: () => undefined }, () => resolvedSyncPromise({})),
  });
}

function installTestAsyncContextStrategy(): void {
  const asyncStorage = new AsyncLocalStorage<TestStore>();

  function getScopes(): TestStore {
    return (
      asyncStorage.getStore() || {
        scope: getDefaultCurrentScope(),
        isolationScope: getDefaultIsolationScope(),
      }
    );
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

function collectSpans(): Array<{ name: string; spanId: string; parentSpanId: string | undefined }> {
  const spans: ReturnType<typeof collectSpans> = [];
  getClient()!.on('spanEnd', (span: Span) => {
    const { name, span_id, parent_span_id } = spanToJSON(span);
    spans.push({ name, spanId: span_id, parentSpanId: parent_span_id });
  });
  return spans;
}

type InstanceDecorator = (instance: unknown) => unknown;
type CreateOptions = { instrument?: { instanceDecorator?: InstanceDecorator } } & Record<string, unknown>;

function hasInstrument(arg: unknown): arg is CreateOptions {
  return typeof arg === 'object' && arg !== null && 'instrument' in arg;
}

async function createNestApp(
  args: unknown[],
  moduleVersion = '12.7.0',
): Promise<{ args: unknown[]; options: CreateOptions; decorate: <T>(instance: T) => T }> {
  const ctx = { arguments: args, moduleVersion };
  let decorate: InstanceDecorator | undefined;
  let options: CreateOptions | undefined;

  await tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_APP_CREATION).tracePromise(async () => {
    options = ctx.arguments.find(hasInstrument);
  }, ctx);

  decorate = options?.instrument?.instanceDecorator;
  if (!options || !decorate) {
    throw new Error('NestFactory.create options has no instance decorator');
  }

  return { args: ctx.arguments, options, decorate: decorate as <T>(instance: T) => T };
}

describe('NestJS orchestrion subscriber: app_creation', () => {
  afterEach(() => {
    setAsyncContextStrategy(undefined);
    SentryCore.getMainCarrier().__SENTRY__ = undefined;
  });

  // Grab the bound span off the channel payload so we can assert on it
  // after the operation settles. subscriber stamps it at `start` on
  // `data._sentrySpan`
  function captureSpan(): { getSpan: () => Span | undefined } {
    let span: Span | undefined;
    const grab = (data: OrchestrionChannelContext): void => {
      span ??= (data as { _sentrySpan?: Span })._sentrySpan;
    };
    // The raw node `tracingChannel` type wants all five handlers; only
    // `end`/`asyncEnd` carry the bound span by the time it settles.
    tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_APP_CREATION).subscribe({
      start: () => undefined,
      asyncStart: () => undefined,
      asyncEnd: grab,
      end: grab,
      error: () => undefined,
    });
    return { getSpan: () => span };
  }

  it('opens a "Create Nest App" span with the OTel-compatible op/origin/attributes', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const { getSpan } = captureSpan();
    const channel = tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_APP_CREATION);

    class AppModule {}
    await channel.tracePromise(async () => ({ app: true }), { arguments: [AppModule], moduleVersion: '10.4.1' });

    const span = getSpan();
    expect(span).toBeDefined();
    const json = spanToJSON(span!);
    expect(json.name).toBe('Create Nest App');
    expect(json.attributes['sentry.op']).toBe('function');
    expect(json.attributes['sentry.origin']).toBe('auto.http.nestjs');
    expect(json.attributes).toMatchObject({
      component: '@nestjs/core',
      'nestjs.type': 'app_creation',
      'nestjs.version': '10.4.1',
      'nestjs.module': 'AppModule',
    });
    // Span was ended on `asyncEnd`.
    expect(json.end_timestamp).toBeDefined();
  });

  it('omits optional attributes when version/module are absent', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const { getSpan } = captureSpan();
    const channel = tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_APP_CREATION);

    await channel.tracePromise(async () => ({ app: true }), { arguments: [] });

    const json = spanToJSON(getSpan()!);
    expect(json.attributes['nestjs.version']).toBeUndefined();
    expect(json.attributes['nestjs.module']).toBeUndefined();
    expect(json.attributes['nestjs.type']).toBe('app_creation');
  });
});

type AnyFn = (this: unknown, ...args: unknown[]) => unknown;

describe('NestJS orchestrion subscriber: request_context / request_handler', () => {
  afterEach(() => {
    setAsyncContextStrategy(undefined);
    SentryCore.getMainCarrier().__SENTRY__ = undefined;
  });

  // Drives `RouterExecutionContext.create` over the channel: the subscriber's
  // `start` wraps the callback arg, its `end` reassigns the returned handler on
  // `data.result`. `makeHandler` stands in for the real `create` body. Returns
  // the effective return (the substituted `data.result`) and the
  // wrapped callback (`data.arguments[1]`).
  function driveCreate(
    instance: object,
    callback: AnyFn,
    moduleVersion: string | undefined,
    makeHandler: (data: OrchestrionChannelContext) => AnyFn,
  ): { effectiveHandler: AnyFn; wrappedCallback: AnyFn } {
    const channel = tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_ROUTER_CONTEXT);
    const data: OrchestrionChannelContext = { arguments: [instance, callback], moduleVersion };
    channel.traceSync(() => makeHandler(data), data);
    return { effectiveHandler: data.result as AnyFn, wrappedCallback: data.arguments[1] as AnyFn };
  }

  it('opens a request_context span (named Controller.method) with OTel-compatible attributes', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    class CatsController {}
    const instance = new CatsController();
    function getCats(): string {
      return 'cats';
    }

    let contextSpanJson: ReturnType<typeof spanToJSON> | undefined;
    const { effectiveHandler } = driveCreate(instance, getCats, '10.4.1', () => {
      // The per-request handler `create` returns. Capture the active span
      // here: when invoked it runs inside the request_context span.
      return function perRequest(): unknown {
        contextSpanJson = spanToJSON(getActiveSpan()!);
        return 'ok';
      };
    });

    effectiveHandler.call(undefined, {
      method: 'GET',
      originalUrl: '/cats?q=1',
      url: '/cats?q=1',
      route: { path: '/cats' },
    });

    expect(contextSpanJson).toBeDefined();
    expect(contextSpanJson!.name).toBe('CatsController.getCats');
    expect(contextSpanJson!.attributes['sentry.op']).toBe('function');
    expect(contextSpanJson!.attributes['sentry.origin']).toBe('auto.http.nestjs');
    expect(contextSpanJson!.attributes).toMatchObject({
      component: '@nestjs/core',
      'code.function.name': 'CatsController.getCats',
      'nestjs.type': 'request_context',
      'nestjs.controller': 'CatsController',
      'nestjs.callback': 'getCats',
      'nestjs.version': '10.4.1',
      'http.route': '/cats',
      'http.request.method': 'GET',
      'url.full': '/cats?q=1',
    });
  });

  it('wraps the callback arg into a request_handler span, preserving its name', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    class CatsController {}
    const instance = new CatsController();
    let handlerSpanJson: ReturnType<typeof spanToJSON> | undefined;
    function getCats(): string {
      handlerSpanJson = spanToJSON(getActiveSpan()!);
      return 'cats';
    }

    const { wrappedCallback } = driveCreate(instance, getCats, '10.4.1', () => () => undefined);

    // `create`'s callback was replaced with wrapper that preserves `.name`
    expect(wrappedCallback).not.toBe(getCats);
    expect(wrappedCallback.name).toBe('getCats');

    wrappedCallback.call(instance);

    expect(handlerSpanJson).toBeDefined();
    // With span streaming, the span name is low cardinality and the callback name
    // only stays on the `nestjs.callback` attribute.
    expect(handlerSpanJson!.name).toBe('Request handler');
    expect(handlerSpanJson!.attributes['sentry.op']).toBe('handler');
    expect(handlerSpanJson!.attributes['sentry.origin']).toBe('auto.http.nestjs');
    expect(handlerSpanJson!.attributes).toMatchObject({
      component: '@nestjs/core',
      'nestjs.type': 'handler',
      'nestjs.callback': 'getCats',
      'nestjs.version': '10.4.1',
    });
  });

  it('keeps own properties (including symbols) of the callback', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    class CatsController {}
    const lockSymbol = Symbol('nestjs:locks:one-instance');
    function getCats(): string {
      return 'cats';
    }
    Object.assign(getCats, { [lockSymbol]: { ttl: 5000 } });

    const { wrappedCallback } = driveCreate(new CatsController(), getCats, '10.4.1', () => () => undefined);

    expect(wrappedCallback).not.toBe(getCats);
    expect((wrappedCallback as unknown as Record<symbol, unknown>)[lockSymbol]).toEqual({ ttl: 5000 });
  });

  it('names the request_handler span after the callback in static mode', () => {
    installTestAsyncContextStrategy();
    initTestClient('static');
    subscribeToNestChannels();

    class CatsController {}
    const instance = new CatsController();
    let handlerSpanJson: ReturnType<typeof spanToJSON> | undefined;
    function getCats(): string {
      handlerSpanJson = spanToJSON(getActiveSpan()!);
      return 'cats';
    }

    const { wrappedCallback } = driveCreate(instance, getCats, '10.4.1', () => () => undefined);
    wrappedCallback.call(instance);

    expect(handlerSpanJson!.name).toBe('getCats');
  });

  it('nests the request_handler span under the request_context span', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    class CatsController {}
    const instance = new CatsController();
    let contextSpanId: string | undefined;
    let handlerParentSpanId: string | undefined;
    function getCats(): string {
      handlerParentSpanId = spanToJSON(getActiveSpan()!).parent_span_id;
      return 'cats';
    }

    // per-request handler calls the (wrapped) callback, like the real one.
    const { effectiveHandler } = driveCreate(instance, getCats, undefined, data => {
      return function perRequest(this: unknown): unknown {
        contextSpanId = getActiveSpan()!.spanContext().spanId;
        return (data.arguments[1] as AnyFn).call(instance);
      };
    });

    effectiveHandler.call(undefined, { method: 'GET', route: { path: '/cats' } });

    expect(contextSpanId).toBeDefined();
    expect(handlerParentSpanId).toBe(contextSpanId);
  });

  describe('root span name', () => {
    class CatsController {}

    // Runs each request through the wrapped per-request handler, inside of `rootSpanOptions`.
    function handleRequestInRootSpan(
      rootSpanOptions: Parameters<typeof startSpan>[0],
      requests: object | object[],
      perRequest: AnyFn = () => 'ok',
    ): ReturnType<typeof spanToJSON> {
      installTestAsyncContextStrategy();
      initTestClient();
      subscribeToNestChannels();

      const { effectiveHandler } = driveCreate(
        new CatsController(),
        () => 'cats',
        '12.5.1',
        () => perRequest,
      );

      let rootSpan: Span | undefined;
      try {
        startSpan(rootSpanOptions, span => {
          rootSpan = span;
          for (const request of [requests].flat()) {
            effectiveHandler.call(undefined, request);
          }
        });
      } catch {
        // the root span is asserted on, not the error
      }
      return spanToJSON(rootSpan!);
    }

    const HTTP_SERVER_SPAN = {
      name: 'POST',
      attributes: {
        [SENTRY_OP]: HTTP_SERVER,
        [SENTRY_SEGMENT_NAME_SOURCE]: 'url' as const,
        [HTTP_REQUEST_METHOD]: 'POST',
      },
    };

    it('names the http.server root span after the route if no framework integration did', () => {
      const rootSpan = handleRequestInRootSpan(HTTP_SERVER_SPAN, { method: 'POST', route: { path: '/cats/:id' } });

      expect(rootSpan.name).toBe('POST /cats/:id');
      expect(rootSpan.attributes).toMatchObject({
        [HTTP_ROUTE]: '/cats/:id',
        [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
      });
    });

    it('names the http.server root span if the request is rejected before it reaches the controller', () => {
      const rootSpan = handleRequestInRootSpan(
        HTTP_SERVER_SPAN,
        { method: 'POST', route: { path: '/cats/:id' } },
        () => {
          throw new Error('Forbidden resource');
        },
      );

      expect(rootSpan.name).toBe('POST /cats/:id');
    });

    it('keeps the route that a framework integration set', () => {
      // E.g. for a catch-all route, where the Express integration and Nest report different routes.
      const request = { method: 'POST', baseUrl: '', route: { path: '/*' } };
      const rootSpan = handleRequestInRootSpan(
        {
          name: 'POST /',
          attributes: {
            ...HTTP_SERVER_SPAN.attributes,
            [SENTRY_SEGMENT_NAME_SOURCE]: 'route',
            [HTTP_ROUTE]: '/',
          },
        },
        // Twice, as if the first handler called `next()`
        [request, request],
      );

      expect(rootSpan.name).toBe('POST /');
      expect(rootSpan.attributes[HTTP_ROUTE]).toBe('/');
    });

    it('does not use the route if the Nest app is mounted on another app', () => {
      const rootSpan = handleRequestInRootSpan(HTTP_SERVER_SPAN, {
        method: 'POST',
        baseUrl: '/api',
        route: { path: '/cats/:id' },
      });

      expect(rootSpan.name).toBe('POST');
      expect(rootSpan.attributes[HTTP_ROUTE]).toBeUndefined();
    });

    it('uses the last matched route if a handler passes the request on with `next()`', () => {
      const rootSpan = handleRequestInRootSpan(HTTP_SERVER_SPAN, [
        { method: 'POST', route: { path: '/cats/:any' } },
        { method: 'POST', route: { path: '/cats/:id' } },
      ]);

      expect(rootSpan.name).toBe('POST /cats/:id');
      expect(rootSpan.attributes[HTTP_ROUTE]).toBe('/cats/:id');
    });

    it('does not rename the root span if the request has no route', () => {
      const rootSpan = handleRequestInRootSpan(HTTP_SERVER_SPAN, { method: 'POST' });

      expect(rootSpan.name).toBe('POST');
      expect(rootSpan.attributes[HTTP_ROUTE]).toBeUndefined();
      expect(rootSpan.attributes[SENTRY_SEGMENT_NAME_SOURCE]).toBe('url');
    });

    it('does not rename a root span that is not an http.server span', () => {
      const rootSpan = handleRequestInRootSpan(
        { name: 'custom root', attributes: { [SENTRY_OP]: 'task' } },
        { method: 'POST', route: { path: '/cats/:id' } },
      );

      expect(rootSpan.name).toBe('custom root');
      expect(rootSpan.attributes[HTTP_ROUTE]).toBeUndefined();
    });
  });

  describe('transaction name of error events', () => {
    class CatsController {}

    // Returns the transaction name that an error thrown in a guard gets.
    function getTransactionNameInHandler(request: object): string | undefined {
      installTestAsyncContextStrategy();
      initTestClient();
      subscribeToNestChannels();

      let transactionName: string | undefined;
      const { effectiveHandler } = driveCreate(
        new CatsController(),
        () => 'cats',
        '12.5.1',
        () => () => {
          transactionName = SentryCore.getIsolationScope().getScopeData().transactionName;
        },
      );

      withIsolationScope(isolationScope => {
        isolationScope.setTransactionName('set before Nest');
        effectiveHandler.call(undefined, request);
      });
      return transactionName;
    }

    it('is the route before guards run', () => {
      expect(getTransactionNameInHandler({ method: 'post', baseUrl: '', route: { path: '/cats/:id' } })).toBe(
        'POST /cats/:id',
      );
    });

    it('is kept if the Nest app is mounted on another app', () => {
      expect(getTransactionNameInHandler({ method: 'POST', baseUrl: '/api', route: { path: '/cats/:id' } })).toBe(
        'set before Nest',
      );
    });

    it('is kept on Fastify, where the Fastify integration sets it', () => {
      expect(getTransactionNameInHandler({ method: 'POST', routeOptions: { url: '/cats/:id' } })).toBe(
        'set before Nest',
      );
    });

    it('is kept if the request has no route', () => {
      expect(getTransactionNameInHandler({ method: 'POST' })).toBe('set before Nest');
    });

    it('is not set on the default isolation scope', () => {
      installTestAsyncContextStrategy();
      initTestClient();
      subscribeToNestChannels();

      const { effectiveHandler } = driveCreate(
        new CatsController(),
        () => 'cats',
        '12.5.1',
        () => () => undefined,
      );
      effectiveHandler.call(undefined, { method: 'POST', route: { path: '/cats/:id' } });

      expect(getDefaultIsolationScope().getScopeData().transactionName).toBeUndefined();
    });
  });
});

describe('NestJS orchestrion subscriber: instance discovery', () => {
  afterEach(() => {
    setAsyncContextStrategy(undefined);
    SentryCore.getMainCarrier().__SENTRY__ = undefined;
  });

  it('leaves the NestFactory.create arguments alone unless traceUndecoratedComponents is on', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    nestIntegration().setup!(getClient()!);
    subscribeToNestChannels();

    const options = { logger: false };
    const withOptions = { arguments: [class AppModule {}, options], moduleVersion: '12.7.0' };
    const withoutOptions = { arguments: [class AppModule {}], moduleVersion: '12.7.0' };
    const channel = tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_APP_CREATION);
    await channel.tracePromise(async () => undefined, withOptions);
    await channel.tracePromise(async () => undefined, withoutOptions);

    expect(withOptions.arguments).toHaveLength(2);
    expect(withOptions.arguments[1]).toBe(options);
    expect(options).toEqual({ logger: false });
    expect(withoutOptions.arguments).toHaveLength(1);
  });

  it('adds the instance decorator when traceUndecoratedComponents is on', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    nestIntegration({ traceUndecoratedComponents: true }).setup!(getClient()!);
    subscribeToNestChannels();

    const { decorate } = await createNestApp([class AppModule {}]);

    expect(decorate).toBeTypeOf('function');
  });

  it.each([undefined, '10.4.22', '11.1.4', '11.1.29', '11.2.1'])(
    'leaves the NestFactory.create arguments alone on @nestjs/core %s',
    async moduleVersion => {
      installTestAsyncContextStrategy();
      initTestClient();
      setInstanceDiscoveryOptions(getClient()!, { traceUndecoratedComponents: true });
      subscribeToNestChannels();

      const ctx = { arguments: [class AppModule {}], moduleVersion };
      await tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_APP_CREATION).tracePromise(
        async () => undefined,
        ctx,
      );

      expect(ctx.arguments).toHaveLength(1);
    },
  );

  it('adds an instance decorator to the options passed to NestFactory.create', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    setInstanceDiscoveryOptions(getClient()!, { traceUndecoratedComponents: true });
    subscribeToNestChannels();

    const { decorate } = await createNestApp([class AppModule {}, { logger: false }]);

    expect(decorate).toBeTypeOf('function');
  });

  it('opens a span for a guard that has no @Injectable()', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    setInstanceDiscoveryOptions(getClient()!, { traceUndecoratedComponents: true });
    subscribeToNestChannels();

    const { decorate } = await createNestApp([class AppModule {}]);

    let spanInside: ReturnType<typeof getActiveSpan>;
    class PlainGuard {
      canActivate(_ctx: unknown) {
        spanInside = getActiveSpan();
        return true;
      }
    }
    const guard = new PlainGuard();

    expect(decorate(guard)).toBe(guard);
    expect(guard.canActivate({})).toBe(true);
    expect(spanToJSON(spanInside!).name).toBe('PlainGuard');
    expect(spanToJSON(spanInside!).attributes['sentry.origin']).toBe('auto.middleware.nestjs.guard');
  });

  it('allows the user defined decorator to run', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    setInstanceDiscoveryOptions(getClient()!, { traceUndecoratedComponents: true });
    subscribeToNestChannels();

    let spanInside: ReturnType<typeof getActiveSpan>;
    class AuthGuard {
      canActivate(_ctx: unknown) {
        return false;
      }
    }
    class DevBypassGuard {
      canActivate(_ctx: unknown) {
        spanInside = getActiveSpan();
        return true;
      }
    }

    const userDecorator = (instance: unknown) => (instance instanceof AuthGuard ? new DevBypassGuard() : instance);

    const { decorate } = await createNestApp([
      class AppModule {},
      { instrument: { instanceDecorator: userDecorator } },
    ]);

    const nestValue = decorate<AuthGuard | DevBypassGuard>(new AuthGuard());

    expect(nestValue.canActivate({})).toBe(true);
    expect(spanToJSON(spanInside!).name).toBe('DevBypassGuard');
  });

  it('supports HTTP adapters', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    setInstanceDiscoveryOptions(getClient()!, { traceUndecoratedComponents: true });
    subscribeToNestChannels();

    class HttpAdapter {
      patch() {}
    }

    const adapter = new HttpAdapter();

    const { args } = await createNestApp([class AppModule {}, adapter, { logger: false }]);

    expect(args[1]).toBe(adapter);
    expect((args[2] as any).instrument.instanceDecorator).toBeTypeOf('function');
    expect((args[2] as any).logger).toBe(false);
  });

  it('adds only one span for instances through @Injectable or instance discovery', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    setInstanceDiscoveryOptions(getClient()!, { traceUndecoratedComponents: true });
    subscribeToNestChannels();

    const spans = collectSpans();

    let spanInside: ReturnType<typeof getActiveSpan>;

    class ExampleGuard {
      canActivate(_ctx: unknown) {
        spanInside = getActiveSpan();
        return true;
      }
    }

    tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_INJECTABLE).traceSync(() => undefined, {
      arguments: [ExampleGuard],
    });

    const { decorate } = await createNestApp([class AppModule {}]);

    decorate(new ExampleGuard()).canActivate({});

    expect(spanToJSON(spanInside!).name).toBe('ExampleGuard');
    expect(spans.filter(s => s.name === 'ExampleGuard')).toHaveLength(1);
  });

  describe('values that are not Nest components', () => {
    it('does not replace methods on built-in prototypes', async () => {
      installTestAsyncContextStrategy();
      initTestClient();
      setInstanceDiscoveryOptions(getClient()!, { traceUndecoratedComponents: true });
      subscribeToNestChannels();
      const { decorate } = await createNestApp([class AppModule {}]);

      const before = {
        promiseCatch: Promise.prototype.catch,
        promiseThen: Promise.prototype.then,
        arrayPrototypeKeys: Reflect.ownKeys(Array.prototype),
        mapPrototypeKeys: Reflect.ownKeys(Map.prototype),
      };

      [Promise.resolve(1), new Map(), [1, 2], {}].forEach(v => decorate(v));

      expect(Promise.prototype.catch).toBe(before.promiseCatch);
      expect(Promise.prototype.then).toBe(before.promiseThen);
      expect(Reflect.ownKeys(Array.prototype)).toEqual(before.arrayPrototypeKeys);
      expect(Reflect.ownKeys(Map.prototype)).toEqual(before.mapPrototypeKeys);
    });
  });
});

describe('NestJS orchestrion subscriber: @Injectable (middleware/guard/pipe/interceptor)', () => {
  afterEach(() => {
    setAsyncContextStrategy(undefined);
    SentryCore.getMainCarrier().__SENTRY__ = undefined;
  });

  // Fire the @Injectable channel against `target` (as if its decorator arrow
  // ran), so the subscriber's `start` patches `target.prototype`.
  function applyInjectable(target: object): void {
    tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_INJECTABLE).traceSync(() => undefined, {
      arguments: [target],
    });
  }

  it('middleware: opens a span on `use`, ended when `next()` is called', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    let spanInside: ReturnType<typeof getActiveSpan>;
    class LoggerMiddleware {
      public use(_req: unknown, _res: unknown, next: () => void): void {
        spanInside = getActiveSpan();
        next();
      }
    }
    applyInjectable(LoggerMiddleware);

    const next = vi.fn();
    new LoggerMiddleware().use({ url: '/' }, {}, next);

    expect(next).toHaveBeenCalledTimes(1);
    const json = spanToJSON(spanInside!);
    expect(json.name).toBe('LoggerMiddleware');
    expect(json.attributes['sentry.op']).toBe('middleware');
    expect(json.attributes['sentry.origin']).toBe('auto.middleware.nestjs');
    // startSpanManual span ends when the proxied `next` is called.
    expect(json.end_timestamp).toBeDefined();
  });

  it('guard: wraps `canActivate` in a span and preserves its return value', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    let spanInside: ReturnType<typeof getActiveSpan>;
    class AuthGuard {
      public canActivate(_ctx: unknown): boolean {
        spanInside = getActiveSpan();
        return true;
      }
    }
    applyInjectable(AuthGuard);

    expect(new AuthGuard().canActivate({ ctx: true })).toBe(true);
    const json = spanToJSON(spanInside!);
    expect(json.name).toBe('AuthGuard');
    expect(json.attributes['sentry.op']).toBe('middleware');
    expect(json.attributes['sentry.origin']).toBe('auto.middleware.nestjs.guard');
  });

  it('pipe: wraps `transform` in a span and preserves its return value', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    let spanInside: ReturnType<typeof getActiveSpan>;
    class ParseIntPipe {
      public transform(value: string, _metadata: unknown): number {
        spanInside = getActiveSpan();
        return Number.parseInt(value, 10);
      }
    }
    applyInjectable(ParseIntPipe);

    expect(new ParseIntPipe().transform('42', { type: 'param' })).toBe(42);
    const json = spanToJSON(spanInside!);
    expect(json.name).toBe('ParseIntPipe');
    expect(json.attributes['sentry.op']).toBe('middleware');
    expect(json.attributes['sentry.origin']).toBe('auto.middleware.nestjs.pipe');
  });

  it('interceptor: opens a before-span (ended at next.handle) and instruments the returned observable', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    // Minimal rxjs-like observable whose subscription records teardown fns.
    const teardowns: Array<() => void> = [];
    const observable = {
      subscribe(): { add: (fn: () => void) => void } {
        return { add: (fn: () => void) => void teardowns.push(fn) };
      },
    };

    let beforeSpan: ReturnType<typeof getActiveSpan>;
    class LoggingInterceptor {
      public intercept(_context: unknown, next: { handle: () => unknown }): unknown {
        beforeSpan = getActiveSpan();
        return next.handle();
      }
    }
    applyInjectable(LoggingInterceptor);

    const next = { handle: () => observable };
    const returned = new LoggingInterceptor().intercept({}, next) as typeof observable;

    // Passthrough: same observable is returned (with `subscribe` proxied).
    expect(returned).toBe(observable);

    const beforeJson = spanToJSON(beforeSpan!);
    expect(beforeJson.name).toBe('LoggingInterceptor');
    expect(beforeJson.attributes['sentry.op']).toBe('middleware');
    expect(beforeJson.attributes['sentry.origin']).toBe('auto.middleware.nestjs.interceptor');
    // before-span ends when `next.handle()` is called.
    expect(beforeJson.end_timestamp).toBeDefined();

    // The returned observable was instrumented: subscribing registers an
    // after-span teardown (proving the after-span was created).
    returned.subscribe();
    expect(teardowns).toHaveLength(1);
    expect(() => teardowns.forEach(fn => fn())).not.toThrow();
  });

  it('async interceptor that awaits before next.handle(): still instruments the after-span', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const teardowns: Array<() => void> = [];
    const observable = {
      subscribe(): { add: (fn: () => void) => void } {
        return { add: (fn: () => void) => void teardowns.push(fn) };
      },
    };

    let beforeSpan: ReturnType<typeof getActiveSpan>;
    class AsyncInterceptor {
      // Awaits *before* calling `next.handle()`, so `intercept` returns a
      // pending Promise while the after-span does not yet exist.
      public async intercept(_context: unknown, next: { handle: () => unknown }): Promise<unknown> {
        beforeSpan = getActiveSpan();
        await Promise.resolve();
        return next.handle();
      }
    }
    applyInjectable(AsyncInterceptor);

    const next = { handle: () => observable };
    const returned = (await new AsyncInterceptor().intercept({}, next)) as typeof observable;

    expect(returned).toBe(observable);
    // before-span ended (when `next.handle()` ran, post-await)
    expect(spanToJSON(beforeSpan!).end_timestamp).toBeDefined();
    // after-span was created AND the observable instrumented despite the await
    returned.subscribe();
    expect(teardowns).toHaveLength(1);
    expect(() => teardowns.forEach(fn => fn())).not.toThrow();
  });

  it('async interceptor that never calls next.handle(): ends the before-span, no after-span', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const teardowns: Array<() => void> = [];
    const observable = {
      subscribe(): { add: (fn: () => void) => void } {
        return { add: (fn: () => void) => void teardowns.push(fn) };
      },
    };

    let beforeSpan: ReturnType<typeof getActiveSpan>;
    class ShortCircuitInterceptor {
      public async intercept(_context: unknown, _next: { handle: () => unknown }): Promise<unknown> {
        beforeSpan = getActiveSpan();
        await Promise.resolve();
        return observable; // short-circuits without calling `next.handle()`
      }
    }
    applyInjectable(ShortCircuitInterceptor);

    const next = { handle: vi.fn() };
    const returned = (await new ShortCircuitInterceptor().intercept({}, next)) as typeof observable;

    expect(returned).toBe(observable);
    expect(next.handle).not.toHaveBeenCalled();
    // before-span is closed even though `next.handle()` (which normally
    // ends it) never ran
    expect(spanToJSON(beforeSpan!).end_timestamp).toBeDefined();
    // no after-span, so the observable is left un-instrumented
    returned.subscribe();
    expect(teardowns).toHaveLength(0);
  });

  it('sync interceptor that short-circuits without next.handle(): ends the before-span', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const teardowns: Array<() => void> = [];
    const observable = {
      subscribe(): { add: (fn: () => void) => void } {
        return { add: (fn: () => void) => void teardowns.push(fn) };
      },
    };

    let beforeSpan: ReturnType<typeof getActiveSpan>;
    class CachingInterceptor {
      // Synchronously returns an Observable without calling `next.handle()`
      // (a cache/validation short-circuit).
      public intercept(_context: unknown, _next: { handle: () => unknown }): unknown {
        beforeSpan = getActiveSpan();
        return observable;
      }
    }
    applyInjectable(CachingInterceptor);

    const next = { handle: vi.fn() };
    const returned = new CachingInterceptor().intercept({}, next) as typeof observable;

    expect(returned).toBe(observable);
    expect(next.handle).not.toHaveBeenCalled();
    // before-span is closed even though `next.handle()` (which normally
    // ends it) never ran
    expect(spanToJSON(beforeSpan!).end_timestamp).toBeDefined();
    // no after-span, so the observable is left un-instrumented
    returned.subscribe();
    expect(teardowns).toHaveLength(0);
  });

  it('stacked async interceptors sharing an ExecutionContext: one after-span, no double-end error', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const teardowns: Array<() => void> = [];
    const observable = {
      subscribe(): { add: (fn: () => void) => void } {
        return { add: (fn: () => void) => void teardowns.push(fn) };
      },
    };

    // NestJS shares one ExecutionContext across every interceptor in a
    // chain. Only the first to reach `next.handle()` opens the (single)
    // after-span; the others must still end their own before-span exactly
    // once and must not throw (relies on `span.end()` being idempotent).
    const context = {};
    let outerBefore: ReturnType<typeof getActiveSpan>;
    let innerBefore: ReturnType<typeof getActiveSpan>;
    class OuterInterceptor {
      public async intercept(_ctx: unknown, next: { handle: () => unknown }): Promise<unknown> {
        outerBefore = getActiveSpan();
        return next.handle();
      }
    }
    class InnerInterceptor {
      public async intercept(_ctx: unknown, next: { handle: () => unknown }): Promise<unknown> {
        innerBefore = getActiveSpan();
        return next.handle();
      }
    }
    applyInjectable(OuterInterceptor);
    applyInjectable(InnerInterceptor);

    const inner = new InnerInterceptor();
    const outer = new OuterInterceptor();
    // Simulate the chain: the outer's `next.handle()` runs the inner
    // interceptor with the same context.
    const next2 = { handle: () => observable };
    const next1 = { handle: () => inner.intercept(context, next2) };

    const returned = (await outer.intercept(context, next1)) as typeof observable;

    expect(returned).toBe(observable);
    // Each interceptor opened and ended its own distinct before-span.
    expect(outerBefore).not.toBe(innerBefore);
    expect(spanToJSON(outerBefore!).end_timestamp).toBeDefined();
    expect(spanToJSON(innerBefore!).end_timestamp).toBeDefined();
    // Exactly one "Interceptors - After Route" span was created for the
    // shared context.
    returned.subscribe();
    expect(teardowns).toHaveLength(1);
    expect(() => teardowns.forEach(fn => fn())).not.toThrow();
  });

  it('skips targets flagged __SENTRY_INTERNAL__', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    class InternalGuard {
      public canActivate(_ctx: unknown): boolean {
        return true;
      }
    }
    (InternalGuard as unknown as { __SENTRY_INTERNAL__?: boolean }).__SENTRY_INTERNAL__ = true;
    const original = InternalGuard.prototype.canActivate;
    applyInjectable(InternalGuard);

    // Not patched: the prototype method is untouched.
    expect(InternalGuard.prototype.canActivate).toBe(original);
  });

  describe('inheritance', () => {
    function setup(): { spans: ReturnType<typeof collectSpans> } {
      installTestAsyncContextStrategy();
      initTestClient();
      subscribeToNestChannels();
      return { spans: collectSpans() };
    }

    it('guard: opens a span for a child that overrides `canActivate`', () => {
      const { spans } = setup();
      class ParentGuard {
        public canActivate(_ctx: unknown): boolean {
          return true;
        }
      }
      class ChildGuard extends ParentGuard {
        public override canActivate(_ctx: unknown): boolean {
          return false;
        }
      }
      applyInjectable(ParentGuard);
      applyInjectable(ChildGuard);

      expect(new ChildGuard().canActivate({})).toBe(false);
      expect(spans.map(span => span.name)).toEqual(['ChildGuard']);
    });

    it('guard: nests the parent span in the child span if the child calls `super.canActivate`', () => {
      const { spans } = setup();
      class ParentGuard {
        public canActivate(_ctx: unknown): boolean {
          return true;
        }
      }
      class ChildGuard extends ParentGuard {
        public override canActivate(ctx: unknown): boolean {
          return super.canActivate(ctx);
        }
      }
      applyInjectable(ParentGuard);
      applyInjectable(ChildGuard);

      expect(new ChildGuard().canActivate({})).toBe(true);
      expect(spans.map(span => span.name)).toEqual(['ParentGuard', 'ChildGuard']);
      expect(spans[0]!.parentSpanId).toBe(spans[1]!.spanId);
    });

    it('guard: opens a span for a child of a plain service', () => {
      const { spans } = setup();
      class UserService {
        public isAdmin(user: string): boolean {
          return user === 'admin';
        }
      }
      class AdminGuard extends UserService {
        public canActivate(context: { user: string }): boolean {
          return this.isAdmin(context.user);
        }
      }
      applyInjectable(UserService);
      applyInjectable(AdminGuard);

      expect(new AdminGuard().canActivate({ user: 'admin' })).toBe(true);
      expect(spans.map(span => span.name)).toEqual(['AdminGuard']);
    });

    it('guard: opens a span for each child that inherits `canActivate` from a parent without `@Injectable`', () => {
      const { spans } = setup();
      class UndecoratedGuard {
        public canActivate(_ctx: unknown): boolean {
          return true;
        }
      }
      class FirstGuard extends UndecoratedGuard {}
      class SecondGuard extends UndecoratedGuard {}
      applyInjectable(FirstGuard);
      applyInjectable(SecondGuard);

      new FirstGuard().canActivate({});
      new SecondGuard().canActivate({});

      expect(spans.map(span => span.name)).toEqual(['FirstGuard', 'SecondGuard']);
    });

    it('pipe: opens a span for a child that overrides `transform`', () => {
      const { spans } = setup();
      class ParentPipe {
        public transform(_value: unknown, _metadata: unknown): unknown {
          return 'parent';
        }
      }
      class ChildPipe extends ParentPipe {
        public override transform(_value: unknown, _metadata: unknown): unknown {
          return 'child';
        }
      }
      applyInjectable(ParentPipe);
      applyInjectable(ChildPipe);

      expect(new ChildPipe().transform('value', {})).toBe('child');
      expect(spans.map(span => span.name)).toEqual(['ChildPipe']);
    });

    it('middleware: nests the parent span in the child span if the child calls `super.use`', () => {
      const { spans } = setup();
      class ParentMiddleware {
        public use(_req: unknown, _res: unknown, next: () => void): void {
          next();
        }
      }
      class ChildMiddleware extends ParentMiddleware {
        public override use(req: unknown, res: unknown, next: () => void): void {
          super.use(req, res, next);
        }
      }
      applyInjectable(ParentMiddleware);
      applyInjectable(ChildMiddleware);

      const next = vi.fn();
      new ChildMiddleware().use({}, {}, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(spans.map(span => span.name)).toEqual(['ParentMiddleware', 'ChildMiddleware']);
      expect(spans[0]!.parentSpanId).toBe(spans[1]!.spanId);
    });

    it('interceptor: nests the parent span and opens a single after-span if the child calls `super.intercept`', () => {
      const { spans } = setup();
      const teardowns: Array<() => void> = [];
      const observable = {
        subscribe(): { add: (fn: () => void) => void } {
          return { add: (fn: () => void) => void teardowns.push(fn) };
        },
      };
      class ParentInterceptor {
        public intercept(_context: unknown, next: { handle: () => unknown }): unknown {
          return next.handle();
        }
      }
      class ChildInterceptor extends ParentInterceptor {
        public override intercept(context: unknown, next: { handle: () => unknown }): unknown {
          return super.intercept(context, next);
        }
      }
      applyInjectable(ParentInterceptor);
      applyInjectable(ChildInterceptor);

      const returned = new ChildInterceptor().intercept({}, { handle: () => observable }) as typeof observable;
      returned.subscribe();
      teardowns.forEach(teardown => teardown());

      expect(spans.map(span => span.name)).toEqual([
        'ParentInterceptor',
        'ChildInterceptor',
        'Interceptors - After Route',
      ]);
      expect(spans[0]!.parentSpanId).toBe(spans[1]!.spanId);
    });

    it.each([
      ['guard', 'canActivate', [{}]],
      ['pipe', 'transform', ['value', {}]],
      ['middleware', 'use', [{}, {}, () => undefined]],
      ['interceptor', 'intercept', [{}, { handle: () => ({}) }]],
    ] as const)('%s: opens only the parent span for a child that inherits `%s`', (_component, method, args) => {
      const { spans } = setup();
      class Parent {
        public canActivate(_ctx: unknown): boolean {
          return true;
        }
        public transform(value: unknown, _metadata: unknown): unknown {
          return value;
        }
        public use(_req: unknown, _res: unknown, next: () => void): void {
          next();
        }
        public intercept(_context: unknown, next: { handle: () => unknown }): unknown {
          return next.handle();
        }
      }
      class Child extends Parent {}
      applyInjectable(Parent);
      applyInjectable(Child);

      const child = new Child();
      Reflect.apply(child[method], child, args);

      expect(spans.map(span => span.name)).toEqual(['Parent']);
    });
  });
});

describe('NestJS orchestrion subscriber: @Catch (exception filter)', () => {
  afterEach(() => {
    setAsyncContextStrategy(undefined);
    SentryCore.getMainCarrier().__SENTRY__ = undefined;
  });

  function applyCatch(target: object): void {
    tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_CATCH).traceSync(() => undefined, {
      arguments: [target],
    });
  }

  it('wraps `catch` in an exception_filter span and preserves its return value', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    let spanInside: ReturnType<typeof getActiveSpan>;
    class HttpExceptionFilter {
      public catch(exception: unknown, _host: unknown): string {
        spanInside = getActiveSpan();
        return `handled:${String(exception)}`;
      }
    }
    applyCatch(HttpExceptionFilter);

    const ret = new HttpExceptionFilter().catch('boom', { switchToHttp: () => ({}) });
    expect(ret).toBe('handled:boom');

    const json = spanToJSON(spanInside!);
    expect(json.name).toBe('HttpExceptionFilter');
    expect(json.attributes['sentry.op']).toBe('middleware');
    expect(json.attributes['sentry.origin']).toBe('auto.middleware.nestjs.exception_filter');
  });

  it('opens a span for a child that overrides `catch`', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();
    const spans = collectSpans();

    class ParentFilter {
      public catch(_exception: unknown, _host: unknown): string {
        return 'parent';
      }
    }
    class ChildFilter extends ParentFilter {
      public override catch(_exception: unknown, _host: unknown): string {
        return 'child';
      }
    }
    applyCatch(ParentFilter);
    applyCatch(ChildFilter);

    expect(new ChildFilter().catch(new Error('test'), {})).toBe('child');
    expect(spans.map(span => span.name)).toEqual(['ChildFilter']);
  });

  it('opens only the parent span for a child that inherits `catch`', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();
    const spans = collectSpans();

    class ParentFilter {
      public catch(_exception: unknown, _host: unknown): string {
        return 'parent';
      }
    }
    class ChildFilter extends ParentFilter {}
    applyCatch(ParentFilter);
    applyCatch(ChildFilter);

    expect(new ChildFilter().catch(new Error('test'), {})).toBe('parent');
    expect(spans.map(span => span.name)).toEqual(['ParentFilter']);
  });

  it('does not open a span when exception or host is absent', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    let spanInside: ReturnType<typeof getActiveSpan> = undefined;
    class HttpExceptionFilter {
      public catch(_exception: unknown, _host: unknown): string {
        spanInside = getActiveSpan();
        return 'ok';
      }
    }
    applyCatch(HttpExceptionFilter);

    // Missing host -> guard short-circuits, no span opened.
    new HttpExceptionFilter().catch('boom', undefined);
    expect(spanInside).toBeUndefined();
  });

  // A class can be decorated with both `@Injectable` and `@Catch` (an
  // exception filter that uses DI). Which channel fires first depends on
  // decorator stacking order (decorators apply inner-first): `@Catch` over
  // `@Injectable` fires @Injectable first; `@Injectable` over `@Catch` fires
  // @Catch first. Because the two passes use separate patched-flags, both
  // must wrap their own methods regardless of which channel fires first.
  function fireInjectable(target: object): void {
    tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_INJECTABLE).traceSync(() => undefined, {
      arguments: [target],
    });
  }

  it('still wraps `catch` when the @Injectable channel fired first (dual @Injectable @Catch filter)', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    let spanInside: ReturnType<typeof getActiveSpan>;
    class HttpExceptionFilter {
      public catch(exception: unknown, _host: unknown): string {
        spanInside = getActiveSpan();
        return `handled:${String(exception)}`;
      }
    }
    fireInjectable(HttpExceptionFilter);
    applyCatch(HttpExceptionFilter);

    const ret = new HttpExceptionFilter().catch('boom', { switchToHttp: () => ({}) });
    expect(ret).toBe('handled:boom');

    const json = spanToJSON(spanInside!);
    expect(json.name).toBe('HttpExceptionFilter');
    expect(json.attributes['sentry.op']).toBe('middleware');
    expect(json.attributes['sentry.origin']).toBe('auto.middleware.nestjs.exception_filter');
  });

  it('still wraps `catch` when the @Catch channel fired first (dual @Injectable @Catch filter)', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    let spanInside: ReturnType<typeof getActiveSpan>;
    class HttpExceptionFilter {
      public catch(exception: unknown, _host: unknown): string {
        spanInside = getActiveSpan();
        return `handled:${String(exception)}`;
      }
    }
    applyCatch(HttpExceptionFilter);
    fireInjectable(HttpExceptionFilter);

    const ret = new HttpExceptionFilter().catch('boom', { switchToHttp: () => ({}) });
    expect(ret).toBe('handled:boom');

    const json = spanToJSON(spanInside!);
    expect(json.name).toBe('HttpExceptionFilter');
    expect(json.attributes['sentry.op']).toBe('middleware');
    expect(json.attributes['sentry.origin']).toBe('auto.middleware.nestjs.exception_filter');
  });

  // A (contrived) class that is BOTH a guard (`canActivate`) and an
  // exception filter (`catch`) proves the two passes are independent:
  // neither ordering may let one pass's patched-flag block the other.
  // Both spans must appear either way.
  for (const order of ['injectable-first', 'catch-first'] as const) {
    it(`wraps BOTH canActivate and catch when the ${order} channel fired first`, () => {
      installTestAsyncContextStrategy();
      initTestClient();
      subscribeToNestChannels();

      let guardSpan: ReturnType<typeof getActiveSpan>;
      let filterSpan: ReturnType<typeof getActiveSpan>;
      class GuardAndFilter {
        public canActivate(_ctx: unknown): boolean {
          guardSpan = getActiveSpan();
          return true;
        }
        public catch(exception: unknown, _host: unknown): string {
          filterSpan = getActiveSpan();
          return `handled:${String(exception)}`;
        }
      }

      if (order === 'injectable-first') {
        fireInjectable(GuardAndFilter);
        applyCatch(GuardAndFilter);
      } else {
        applyCatch(GuardAndFilter);
        fireInjectable(GuardAndFilter);
      }

      expect(new GuardAndFilter().canActivate({ ctx: true })).toBe(true);
      expect(new GuardAndFilter().catch('boom', { switchToHttp: () => ({}) })).toBe('handled:boom');

      expect(spanToJSON(guardSpan!).attributes['sentry.origin']).toBe('auto.middleware.nestjs.guard');
      expect(spanToJSON(filterSpan!).attributes['sentry.origin']).toBe('auto.middleware.nestjs.exception_filter');
    });
  }
});

describe('NestJS orchestrion subscriber: schedule / event / bullmq', () => {
  afterEach(() => {
    setAsyncContextStrategy(undefined);
    SentryCore.getMainCarrier().__SENTRY__ = undefined;
    vi.restoreAllMocks();
  });

  // Drive a decorator-factory channel: node's traceSync sets `data.result`
  // to the factory's return (our `originalDecorator`), then the subscriber's
  // `end` reassigns `data.result`. Returns effective (wrapped) decorator.
  function driveFactory(channelName: string, factoryArgs: unknown[], originalDecorator: AnyFn): AnyFn {
    const data: OrchestrionChannelContext = { arguments: factoryArgs };
    tracingChannel<OrchestrionChannelContext>(channelName).traceSync(() => originalDecorator, data);
    return data.result as AnyFn;
  }

  it('schedule @Cron: wraps the handler with isolation scope + error capture, preserving name', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();
    const captureSpy = vi.spyOn(SentryCore, 'captureException').mockReturnValue('event-id');

    let originalCalled = false;
    const original: AnyFn = (_t, _k, descriptor) => {
      originalCalled = true;
      return descriptor;
    };
    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_SCHEDULE_CRON, ['*/5 * * * *'], original);

    const handler = function doCron(): void {
      throw new Error('cron boom');
    };
    const descriptor: PropertyDescriptor = { value: handler, configurable: true };
    wrappedDecorator({}, 'doCron', descriptor);

    expect(originalCalled).toBe(true);
    expect(descriptor.value).not.toBe(handler);
    expect((descriptor.value as AnyFn).name).toBe('doCron');

    expect(() => (descriptor.value as AnyFn)()).toThrow('cron boom');
    expect(captureSpy).toHaveBeenCalledWith(expect.any(Error), {
      mechanism: { handled: false, type: 'auto.function.nestjs.cron' },
    });
  });

  it('schedule @Interval: captures async (rejected) errors with the interval mechanism', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();
    const captureSpy = vi.spyOn(SentryCore, 'captureException').mockReturnValue('event-id');

    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_SCHEDULE_INTERVAL, [1000], (_t, _k, d) => d);
    const descriptor: PropertyDescriptor = {
      value: async function doInterval(): Promise<never> {
        throw new Error('interval boom');
      },
      configurable: true,
    };
    wrappedDecorator({}, 'doInterval', descriptor);

    await expect((descriptor.value as AnyFn)()).rejects.toThrow('interval boom');
    expect(captureSpy).toHaveBeenCalledWith(expect.any(Error), {
      mechanism: { handled: false, type: 'auto.function.nestjs.interval' },
    });
  });

  it('event @OnEvent: opens an event.nestjs transaction named from the event', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_ONEVENT, ['user.created'], (_t, _k, d) => d);

    let spanInside: Span | undefined;
    const descriptor: PropertyDescriptor = {
      value: async function onUserCreated(): Promise<string> {
        spanInside = getActiveSpan();
        return 'ok';
      },
      configurable: true,
    };
    wrappedDecorator({}, 'onUserCreated', descriptor);

    await (descriptor.value as AnyFn)();

    const json = spanToJSON(spanInside!);
    expect(json.name).toBe('user.created');
    expect(json.attributes['sentry.op']).toBe('function');
    expect(json.attributes['code.function.name']).toBe('user.created');
    expect(json.attributes['sentry.description']).toBe('event user.created');
    expect(json.attributes['sentry.origin']).toBe('auto.event.nestjs');
  });

  it('event @OnEvent: keeps the transaction-mode span name when span streaming is off', async () => {
    installTestAsyncContextStrategy();
    initTestClient('static');
    subscribeToNestChannels();

    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_ONEVENT, ['user.created'], (_t, _k, d) => d);

    let spanInside: Span | undefined;
    const descriptor: PropertyDescriptor = {
      value: async function onUserCreated(): Promise<string> {
        spanInside = getActiveSpan();
        return 'ok';
      },
      configurable: true,
    };
    wrappedDecorator({}, 'onUserCreated', descriptor);

    await (descriptor.value as AnyFn)();

    const json = spanToJSON(spanInside!);
    expect(json.name).toBe('event user.created');
    expect(json.attributes['sentry.description']).toBeUndefined();
  });

  it('bullmq @Processor: patches `process` into a queue.process transaction (string queue name)', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    let originalCalled = false;
    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_PROCESSOR, ['emails'], () => {
      originalCalled = true;
    });

    let spanInside: Span | undefined;
    class EmailProcessor {
      public async process(_job: unknown): Promise<string> {
        spanInside = getActiveSpan();
        return 'done';
      }
    }
    const originalProcess = EmailProcessor.prototype.process;
    wrappedDecorator(EmailProcessor);

    expect(originalCalled).toBe(true);
    expect(EmailProcessor.prototype.process).not.toBe(originalProcess);

    await new EmailProcessor().process({});
    const json = spanToJSON(spanInside!);
    expect(json.name).toBe('process emails');
    expect(json.attributes['sentry.op']).toBe('queue.process');
    expect(json.attributes['sentry.origin']).toBe('auto.queue.nestjs.bullmq');
    expect(json.attributes).toMatchObject({
      'messaging.system': 'bullmq',
      'messaging.destination.name': 'emails',
    });
  });

  it('bullmq @Processor: derives the queue name from an options object', async () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_PROCESSOR, [{ name: 'reports' }], () => undefined);

    let spanInside: Span | undefined;
    class ReportsProcessor {
      public async process(): Promise<void> {
        spanInside = getActiveSpan();
      }
    }
    wrappedDecorator(ReportsProcessor);
    return new ReportsProcessor().process().then(() => {
      expect(spanToJSON(spanInside!).name).toBe('process reports');
    });
  });

  it('bullmq @Processor: keeps the transaction-mode span name when span streaming is off', async () => {
    installTestAsyncContextStrategy();
    initTestClient('static');
    subscribeToNestChannels();

    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_PROCESSOR, ['emails'], () => undefined);

    let spanInside: Span | undefined;
    class EmailProcessor {
      public async process(): Promise<void> {
        spanInside = getActiveSpan();
      }
    }
    wrappedDecorator(EmailProcessor);

    await new EmailProcessor().process();
    expect(spanToJSON(spanInside!).name).toBe('emails process');
  });

  it.each(['stream', 'static'] as const)(
    'bullmq @Processor: names an unresolved queue `process` in %s mode',
    async traceLifecycle => {
      installTestAsyncContextStrategy();
      initTestClient(traceLifecycle);
      subscribeToNestChannels();

      const wrappedDecorator = driveFactory(CHANNELS.NESTJS_PROCESSOR, [undefined], () => undefined);

      let spanInside: Span | undefined;
      class AnonymousProcessor {
        public async process(): Promise<void> {
          spanInside = getActiveSpan();
        }
      }
      wrappedDecorator(AnonymousProcessor);

      await new AnonymousProcessor().process();
      const json = spanToJSON(spanInside!);
      expect(json.name).toBe('process');
      // An unresolved queue is an absent destination, so the attribute is omitted rather than sent as
      // a placeholder.
      expect(json.attributes['messaging.destination.name']).toBeUndefined();
    },
  );

  it('schedule @Timeout: captures sync errors with the timeout mechanism', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();
    const captureSpy = vi.spyOn(SentryCore, 'captureException').mockReturnValue('event-id');

    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_SCHEDULE_TIMEOUT, [1000], (_t, _k, d) => d);
    const descriptor: PropertyDescriptor = {
      value: function doTimeout(): void {
        throw new Error('timeout boom');
      },
      configurable: true,
    };
    wrappedDecorator({}, 'doTimeout', descriptor);

    expect(() => (descriptor.value as AnyFn)()).toThrow('timeout boom');
    expect(captureSpy).toHaveBeenCalledWith(expect.any(Error), {
      mechanism: { handled: false, type: 'auto.function.nestjs.timeout' },
    });
  });

  it('schedule @Cron: skips wrapping handlers flagged __SENTRY_INTERNAL__', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_SCHEDULE_CRON, ['*/5 * * * *'], (_t, _k, d) => d);
    const handler = function doCron(): void {};
    const descriptor: PropertyDescriptor = { value: handler, configurable: true };
    wrappedDecorator({ __SENTRY_INTERNAL__: true }, 'doCron', descriptor);

    expect(descriptor.value).toBe(handler);
  });

  it.each([
    { label: 'symbol', event: Symbol('user.created'), expected: 'Symbol(user.created)' },
    { label: 'string array', event: ['user.created', 'user.updated'], expected: 'user.created,user.updated' },
    {
      label: 'mixed array',
      event: [Symbol('user.created'), 'user.updated'],
      expected: 'Symbol(user.created),user.updated',
    },
  ])('event @OnEvent: names the transaction from a $label event', async ({ event, expected }) => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_ONEVENT, [event], (_t, _k, d) => d);

    let spanInside: Span | undefined;
    const descriptor: PropertyDescriptor = {
      value: async function onEvent(): Promise<string> {
        spanInside = getActiveSpan();
        return 'ok';
      },
      configurable: true,
    };
    wrappedDecorator({}, 'onEvent', descriptor);

    await (descriptor.value as AnyFn)();

    expect(spanToJSON(spanInside!).name).toBe(expected);
  });

  it('bullmq @Processor: skips wrapping when the class is flagged __SENTRY_INTERNAL__', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const wrappedDecorator = driveFactory(CHANNELS.NESTJS_PROCESSOR, ['emails'], () => undefined);

    class InternalProcessor {
      public async process(): Promise<void> {}
    }
    (InternalProcessor as { __SENTRY_INTERNAL__?: boolean }).__SENTRY_INTERNAL__ = true;
    const originalProcess = InternalProcessor.prototype.process;
    wrappedDecorator(InternalProcessor);

    expect(InternalProcessor.prototype.process).toBe(originalProcess);
  });

  it('bullmq @Processor: does not double-wrap the process method', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    class EmailProcessor {
      public async process(): Promise<void> {}
    }
    const originalProcess = EmailProcessor.prototype.process;

    driveFactory(CHANNELS.NESTJS_PROCESSOR, ['emails'], () => undefined)(EmailProcessor);
    const wrappedProcess = EmailProcessor.prototype.process;
    expect(wrappedProcess).not.toBe(originalProcess);

    driveFactory(CHANNELS.NESTJS_PROCESSOR, ['emails'], () => undefined)(EmailProcessor);
    expect(EmailProcessor.prototype.process).toBe(wrappedProcess);
  });

  it('bullmq @Processor: keeps the name, Reflect metadata, and own properties of `process`', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    class EmailProcessor {
      public async process(): Promise<void> {}
    }
    const originalProcess = EmailProcessor.prototype.process;
    const lockSymbol = Symbol('nestjs:locks:one-instance');
    Reflect.defineMetadata('repro:marker', 'set below', originalProcess);
    Object.assign(originalProcess, { [lockSymbol]: { ttl: 5000 } });

    driveFactory(CHANNELS.NESTJS_PROCESSOR, ['emails'], () => undefined)(EmailProcessor);

    const wrappedProcess = EmailProcessor.prototype.process;
    expect(wrappedProcess).not.toBe(originalProcess);
    expect(wrappedProcess.name).toBe('process');
    expect(Reflect.getMetadata('repro:marker', wrappedProcess)).toBe('set below');
    expect((wrappedProcess as unknown as Record<symbol, unknown>)[lockSymbol]).toEqual({ ttl: 5000 });
  });

  it.each([
    { label: '@Cron', channel: CHANNELS.NESTJS_SCHEDULE_CRON, args: ['*/5 * * * *'] },
    { label: '@Interval', channel: CHANNELS.NESTJS_SCHEDULE_INTERVAL, args: [1000] },
    { label: '@Timeout', channel: CHANNELS.NESTJS_SCHEDULE_TIMEOUT, args: [1000] },
    { label: '@OnEvent', channel: CHANNELS.NESTJS_ONEVENT, args: ['user.created'] },
  ])(
    '$label: preserves Reflect metadata and own properties (including symbols) set by decorators below it',
    ({ channel, args }) => {
      installTestAsyncContextStrategy();
      initTestClient();
      subscribeToNestChannels();

      const lockSymbol = Symbol('nestjs:locks:one-instance');
      const handler = function scheduledJob(): void {};
      Reflect.defineMetadata('repro:marker', 'set below', handler);
      (handler as unknown as Record<string | symbol, unknown>)[lockSymbol] = { ttl: 5000 };
      (handler as unknown as Record<string, unknown>).customFlag = true;

      const wrappedDecorator = driveFactory(channel, args, (_t, _k, d) => d);
      const descriptor: PropertyDescriptor = { value: handler, configurable: true };
      wrappedDecorator({}, 'scheduledJob', descriptor);

      const wrapped = descriptor.value as AnyFn;
      expect(wrapped).not.toBe(handler);
      expect(Reflect.getMetadata('repro:marker', wrapped)).toBe('set below');
      expect((wrapped as unknown as Record<string | symbol, unknown>)[lockSymbol]).toEqual({ ttl: 5000 });
      expect((wrapped as unknown as Record<string, unknown>).customFlag).toBe(true);
    },
  );

  it('@Cron still wraps a method whose inner decorator copied an instrumented @OnEvent handler', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    const descriptor: PropertyDescriptor = { value: function onUserCreated(): void {}, configurable: true };
    driveFactory(CHANNELS.NESTJS_ONEVENT, ['user.created'], (_t, _k, d) => d)({}, 'onUserCreated', descriptor);
    SentryTraced()({}, 'onUserCreated', descriptor);
    const tracedMethod = descriptor.value as AnyFn;

    driveFactory(CHANNELS.NESTJS_SCHEDULE_CRON, ['*/5 * * * *'], (_t, _k, d) => d)({}, 'onUserCreated', descriptor);

    expect(descriptor.value).not.toBe(tracedMethod);
  });

  it('@OnEvent: keeps the listeners of every stacked @OnEvent around @SentryTraced', () => {
    installTestAsyncContextStrategy();
    initTestClient();
    subscribeToNestChannels();

    // Appends to the listener metadata of the method like `@OnEvent()` of `@nestjs/event-emitter` does.
    const nestOnEvent =
      (event: string): AnyFn =>
      (_t, _k, descriptor) => {
        const method = (descriptor as PropertyDescriptor).value as AnyFn;
        const listeners = (Reflect.getMetadata('EVENT_LISTENER_METADATA', method) as unknown[] | undefined) ?? [];
        Reflect.defineMetadata('EVENT_LISTENER_METADATA', [...listeners, { event }], method);
        return descriptor;
      };
    const descriptor: PropertyDescriptor = { value: async function onOrder(): Promise<void> {}, configurable: true };

    driveFactory(CHANNELS.NESTJS_ONEVENT, ['order.deleted'], nestOnEvent('order.deleted'))({}, 'onOrder', descriptor);
    SentryTraced()({}, 'onOrder', descriptor);
    driveFactory(CHANNELS.NESTJS_ONEVENT, ['order.created'], nestOnEvent('order.created'))({}, 'onOrder', descriptor);

    expect(Reflect.getMetadata('EVENT_LISTENER_METADATA', descriptor.value)).toEqual([
      { event: 'order.deleted' },
      { event: 'order.created' },
    ]);
  });
});
