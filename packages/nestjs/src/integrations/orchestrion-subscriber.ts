import * as diagnosticsChannel from 'node:diagnostics_channel';
import { addNonEnumerableProperty, captureException, debug, isObjectLike, startInactiveSpan } from '@sentry/core';
import type { Mechanism } from '@sentry/core';
import type { OrchestrionChannelContext } from '@sentry/server-utils';
import { bindTracingChannelToSpan } from '@sentry/server-utils';
import { nestjsChannels as CHANNELS } from '@sentry/server-utils/orchestrion/config';
import { DEBUG_BUILD } from '../debug-build';
import { filterReportsExceptions, isExpectedError, registerIntrinsicException } from '../helpers';
import { registerCronMonitor } from './cron-monitoring';
import type { AnyFn } from './helpers';
import { isWrapped, markWrapped, setNestScheduleVersion } from './helpers';
import type { CatchTarget, InjectableTarget, MinimalNestJsExecutionContext } from './types';
import { isCatchAllFilterHost, patchCatchTarget, patchInjectableTarget } from './wrap-components';
import type { EnhancerRole } from './wrap-resolved-components';
import { markExcludeSubclass, patchResolvedEnhancer, patchResolvedMiddleware } from './wrap-resolved-components';
import {
  extractQueueName,
  MECHANISM_INTERVAL,
  MECHANISM_TIMEOUT,
  patchMethodDescriptor,
  patchProcessorTarget,
  sendsCronCheckIns,
  wrapCronHandler,
  wrapEventHandler,
  wrapScheduleHandler,
} from './wrap-handlers';
import { getAppCreationSpanOptions, wrapRequestContextHandler, wrapRouteHandler } from './wrap-route';

const NOOP = (): void => {};

/**
 * Subscribe to a decorator channel (`Injectable`/`Catch`).
 *
 * The orchestrion transform targets the decorator's inner arrow, so `start`
 * receives the decorated class as `arguments[0]`. There is no span around the
 * decorator itself; `patch` installs the prototype-method proxies that open
 * spans later.
 */
function subscribeDecoratorChannel<T>(channelName: string, patch: (target: T) => void): void {
  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(channelName).subscribe({
    start(data) {
      const target = data.arguments?.[0] as T | undefined;
      if (target) {
        patch(target);
      }
    },
    end: NOOP,
    asyncStart: NOOP,
    asyncEnd: NOOP,
    error: NOOP,
  });
}

/**
 * Wrap the method decorator the factory returns so it replaces
 * `descriptor.value` with a wrapped handler before delegating to the
 * original decorator.
 */
function makeMethodDecorator(original: AnyFn, wrapHandler: (handler: AnyFn) => AnyFn): AnyFn {
  return function (this: unknown, ...args: unknown[]): unknown {
    patchMethodDescriptor(
      args[0] as { __SENTRY_INTERNAL__?: boolean } | undefined,
      args[1] as string | symbol | undefined,
      args[2] as PropertyDescriptor | undefined,
      wrapHandler,
    );
    return original.apply(this, args);
  };
}

/**
 * Wrap the class decorator `@Processor` returns so it patches
 * `target.prototype.process` before delegating.
 */
function makeProcessorDecorator(original: AnyFn, queueName: string | undefined): AnyFn {
  return function (this: unknown, ...args: unknown[]): unknown {
    patchProcessorTarget(args[0] as { __SENTRY_INTERNAL__?: boolean; prototype?: { process?: AnyFn } }, queueName);
    return original.apply(this, args);
  };
}

/**
 * Subscribe to a decorator-factory channel. `end` reassigns `data.result` (the
 * decorator the factory returns) with a wrapped version -> `traceSync` returns
 * whatever `end` leaves there. `wrap` receives the original decorator and the
 * channel context (for the factory's args, e.g. the BullMQ queue name).
 */
function subscribeFactoryDecorator(
  channelName: string,
  wrap: (decorator: AnyFn, data: OrchestrionChannelContext) => AnyFn,
): void {
  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(channelName).subscribe({
    start: NOOP,
    end(data) {
      const decorator = data.result;
      if (typeof decorator === 'function' && !isWrapped(decorator as AnyFn)) {
        const wrapped = wrap(decorator as AnyFn, data);
        markWrapped(wrapped);
        data.result = wrapped;
      }
    },
    asyncStart: NOOP,
    asyncEnd: NOOP,
    error: NOOP,
  });
}

let intrinsicExceptionRequested = false;

/**
 * Loads Nest's `IntrinsicException` class for `isExpectedError()`. The import is dynamic, because a static import
 * loads Nest before `Sentry.init()` can instrument it. Call this only when `@nestjs/common` is already loaded.
 */
function loadIntrinsicException(): void {
  if (intrinsicExceptionRequested) {
    return;
  }
  intrinsicExceptionRequested = true;

  import('@nestjs/common').then(registerIntrinsicException, e => {
    DEBUG_BUILD && debug.error('[Nest] Failed to load `@nestjs/common`:', e);
  });
}

/**
 * Whether Nest answers `exception` with the status of the exception, and that status is below 500.
 *
 * This asks the filter, because an error with a `statusCode` can still get a 500 response (e.g. an `AxiosError`).
 */
function isAnsweredBelow500(filter: unknown, exception: unknown): boolean {
  return (
    isObjectLike(filter) &&
    typeof filter.isHttpError === 'function' &&
    !!filter.isHttpError(exception) &&
    isObjectLike(exception) &&
    Number(exception.statusCode) < 500
  );
}

type DefaultFilterMechanism = Pick<Mechanism, 'type' | 'data'>;

/** The mechanism for an exception in a context that is not HTTP, RPC or WebSocket (`ExternalExceptionFilter`). */
function getExternalContextMechanism(args: unknown[]): DefaultFilterMechanism {
  const host = args[1];
  const contextType = isObjectLike(host) && typeof host.getType === 'function' ? host.getType() : undefined;
  if (typeof contextType !== 'string') {
    return { type: 'auto.function.nestjs.default_filter' };
  }

  // The context type can be any string (e.g. `necord`), and the type must name a span op category.
  const category = contextType === 'graphql' || contextType === 'mcp' ? contextType : 'function';
  return { type: `auto.${category}.nestjs.default_filter`, data: { context_type: contextType } };
}

interface DefaultFilterChannelOptions {
  /** A function when the mechanism depends on the arguments of the hooked method. */
  mechanism: string | ((args: unknown[]) => DefaultFilterMechanism);
  /** The position of the exception in the arguments of the hooked method. */
  exceptionIndex?: number;
  shouldIgnore?: (filter: unknown, exception: unknown) => boolean;
}

/**
 * Subscribe to a channel on one of Nest's default exception filters and report the exception it receives.
 * Nest still logs the exception and writes the response.
 */
function subscribeDefaultFilterChannel(
  channelName: string,
  { mechanism, exceptionIndex = 0, shouldIgnore = () => false }: DefaultFilterChannelOptions,
): void {
  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(channelName).subscribe({
    start(data) {
      // Node rethrows an error from a subscriber as an uncaught exception.
      try {
        const exception = data.arguments[exceptionIndex];
        if (
          isExpectedError(exception) ||
          filterReportsExceptions(data.self) ||
          data.arguments.some(isCatchAllFilterHost) ||
          shouldIgnore(data.self, exception)
        ) {
          return;
        }
        const { type, ...mechanismRest } =
          typeof mechanism === 'string' ? { type: mechanism } : mechanism(data.arguments);
        captureException(exception, { mechanism: { handled: false, type, ...mechanismRest } });
      } catch (e) {
        DEBUG_BUILD && debug.error('[Nest] Failed to capture an unhandled exception:', e);
      }
    },
    end: NOOP,
    asyncStart: NOOP,
    asyncEnd: NOOP,
    error: NOOP,
  });
}

/**
 * Subscribe to the diagnostics_channels the orchestrion code transform
 * injects into `@nestjs/*` modules.
 *
 * Opens the same spans as the OTel `Nest` instrumentation, only with
 * different origin.
 *
 * Called from `nestIntegration`'s `setupOnce` when orchestrion is active.
 */
export function subscribeToNestChannels(): void {
  DEBUG_BUILD && debug.log('[instrumentation:nestjs] subscribing to @nestjs channels');

  const seenInterceptorContexts = new WeakSet<MinimalNestJsExecutionContext>();

  // App-creation span: `bindTracingChannelToSpan` opens the span on
  // `start`, makes it the active context for the bootstrap, and ends it
  // on `asyncEnd` (or `end` if `create` throws synchronously).
  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_APP_CREATION),
    data => {
      const moduleCls = data.arguments?.[0] as { name?: string } | undefined;
      return startInactiveSpan(getAppCreationSpanOptions(data.moduleVersion, moduleCls?.name));
    },
  );

  // request_context + request_handler. `RouterExecutionContext.create`
  // runs once per route at setup: it receives `(instance, callback, ...)`
  // and RETURNS the per-request handler. `start` wraps the callback arg
  // (-> handler span per call) and `end` reassigns `data.result` to
  // replace the returned handler (-> request_context span per request).
  const routerMeta = new WeakMap<object, { instanceName: string; callbackName: string; moduleVersion?: string }>();
  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_ROUTER_CONTEXT).subscribe({
    start(data) {
      const instance = data.arguments?.[0] as { constructor?: { name?: string } } | undefined;
      const callback = data.arguments?.[1];
      routerMeta.set(data, {
        instanceName: instance?.constructor?.name || 'UnnamedInstance',
        callbackName: typeof callback === 'function' ? callback.name : '',
        moduleVersion: data.moduleVersion,
      });
      if (typeof callback === 'function') {
        data.arguments[1] = wrapRouteHandler(callback as AnyFn, data.moduleVersion);
      }
    },
    end(data) {
      const handler = data.result;
      const meta = routerMeta.get(data);
      if (typeof handler === 'function' && meta && !isWrapped(handler as AnyFn)) {
        data.result = wrapRequestContextHandler(
          handler as AnyFn,
          meta.instanceName,
          meta.callbackName,
          meta.moduleVersion,
        );
      }
      routerMeta.delete(data);
    },
    asyncStart: NOOP,
    asyncEnd: NOOP,
    error(data) {
      routerMeta.delete(data);
    },
  });

  subscribeDefaultFilterChannel(CHANNELS.NESTJS_HTTP_UNKNOWN_ERROR, {
    mechanism: 'auto.http.nestjs.default_filter',
    shouldIgnore: isAnsweredBelow500,
  });
  subscribeDefaultFilterChannel(CHANNELS.NESTJS_RPC_EXCEPTION, { mechanism: 'auto.rpc.nestjs.default_filter' });
  subscribeDefaultFilterChannel(CHANNELS.NESTJS_WS_EXCEPTION, {
    mechanism: 'auto.websocket.nestjs.default_filter',
    exceptionIndex: 1,
  });
  subscribeDefaultFilterChannel(CHANNELS.NESTJS_EXTERNAL_EXCEPTION, { mechanism: getExternalContextMechanism });

  // @Injectable (middleware/guard/pipe/interceptor) and @Catch
  // (exception filter): both decorators share the
  // `(target) => {...}` inner-arrow shape.
  subscribeDecoratorChannel<InjectableTarget>(CHANNELS.NESTJS_INJECTABLE, target => {
    // `@nestjs/common` is loaded when one of its decorators runs.
    loadIntrinsicException();
    patchInjectableTarget(target, seenInterceptorContexts);
  });

  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_MIDDLEWARE_MAP_TO_CLASS).subscribe({
    start: NOOP,
    end(data) {
      markExcludeSubclass(data.arguments?.[0], data.result);
    },
    asyncStart: NOOP,
    asyncEnd: NOOP,
    error: NOOP,
  });

  // Does not handle the same way as other enhancers so requires a separate method.
  // Patch is in place before Nest binds `instance.use`.
  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_MIDDLEWARE_CREATE_PROXY).subscribe({
    start(data) {
      try {
        patchResolvedMiddleware(data.arguments?.[0]);
      } catch (e) {
        DEBUG_BUILD && debug.error('[Nest] Failed to patch a resolved middleware', e);
      }
    },
    end: NOOP,
    asyncStart: NOOP,
    asyncEnd: NOOP,
    error: NOOP,
  });

  const resolutionChannels: Array<[string, EnhancerRole]> = [
    [CHANNELS.NESTJS_GET_GUARD_INSTANCE, 'guard'],
    [CHANNELS.NESTJS_GET_PIPE_INSTANCE, 'pipe'],
    [CHANNELS.NESTJS_GET_INTERCEPTOR_INSTANCE, 'interceptor'],
  ];

  for (const [channelName, role] of resolutionChannels) {
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(channelName).subscribe({
      start: NOOP,
      end(data) {
        try {
          patchResolvedEnhancer(role, data.result, seenInterceptorContexts);
        } catch (e) {
          DEBUG_BUILD && debug.error('[Nest] Failed to patch a resolved', role, e);
        }
      },
      asyncStart: NOOP,
      asyncEnd: NOOP,
      error: NOOP,
    });
  }

  subscribeDecoratorChannel<CatchTarget>(CHANNELS.NESTJS_CATCH, patchCatchTarget);

  // @Cron/@Interval/@Timeout (schedule), @OnEvent (event), @Processor (bullmq)
  subscribeFactoryDecorator(CHANNELS.NESTJS_SCHEDULE_CRON, (decorator, data) => {
    const cronDecorator = makeMethodDecorator(decorator, handler => wrapCronHandler(handler));
    return function (this: unknown, ...args: unknown[]): unknown {
      const descriptor = args[2] as PropertyDescriptor | undefined;
      const handler: unknown = descriptor?.value;
      const result = cronDecorator.apply(this, args);
      const method: unknown = descriptor?.value;
      setNestScheduleVersion(method, data.moduleVersion);
      if (typeof method === 'function' && typeof handler === 'function' && method !== handler) {
        registerCronMonitor(
          method,
          handler,
          [...(data.arguments || [])],
          args[0],
          args[1] as string | symbol | undefined,
          data.moduleVersion,
        );
      }
      return result;
    };
  });
  // `@nestjs/schedule` passes this function to `CronJob` as `onTick`. When the method already sends
  // check-ins, mark it the way other monitored jobs are marked, so scheduler integrations skip it.
  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.NESTJS_SCHEDULE_EXPLORER_WRAP).subscribe({
    start: NOOP,
    end(data) {
      try {
        if (typeof data.result === 'function' && sendsCronCheckIns(data.arguments?.[0])) {
          addNonEnumerableProperty(data.result, Symbol.for('sentry.cron.monitored'), true);
        }
      } catch (e) {
        DEBUG_BUILD && debug.error('[Nest] Failed to check whether a @Cron() job sends check-ins:', e);
      }
    },
    asyncStart: NOOP,
    asyncEnd: NOOP,
    error: NOOP,
  });
  subscribeFactoryDecorator(CHANNELS.NESTJS_SCHEDULE_INTERVAL, decorator =>
    makeMethodDecorator(decorator, handler => wrapScheduleHandler(handler, MECHANISM_INTERVAL)),
  );
  subscribeFactoryDecorator(CHANNELS.NESTJS_SCHEDULE_TIMEOUT, decorator =>
    makeMethodDecorator(decorator, handler => wrapScheduleHandler(handler, MECHANISM_TIMEOUT)),
  );
  subscribeFactoryDecorator(CHANNELS.NESTJS_ONEVENT, (decorator, data) =>
    makeMethodDecorator(decorator, handler => wrapEventHandler(handler, data.arguments?.[0])),
  );
  subscribeFactoryDecorator(CHANNELS.NESTJS_PROCESSOR, (decorator, data) =>
    makeProcessorDecorator(decorator, extractQueueName(data.arguments?.[0])),
  );
}
