import type { Span } from '@sentry/core';
import {
  captureException,
  getActiveSpan,
  handleCallbackErrors,
  isObjectLike,
  isThenable,
  startInactiveSpan,
  startSpan,
  startSpanManual,
  withActiveSpan,
} from '@sentry/core';
import type { ReflectWithMetadata } from '../helpers';
import { filterReportsExceptions, isExpectedError } from '../helpers';
import type { AnyFn } from './helpers';
import type { Observable } from '../observable';
import { instrumentObservable } from '../observable';
import { copyDecoratorState, getMiddlewareSpanOptions, getNextProxy, isTargetPatched } from './helpers';
import type {
  CallHandler,
  CatchTarget,
  ComponentPrototype,
  InjectableTarget,
  MinimalNestJsExecutionContext,
} from './types';

/**
 * Shared span-emitting logic for `@Injectable`
 * (middleware/guard/pipe/interceptor) and `@Catch` (exception filter) classes.
 * Used by the orchestrion channel subscriber.
 */

// NOTE: Not using `markWrapped()`: A Proxy writes the flag through to the original method,
// so other classes that inherit the method will look wrapped and get no span.
const methodProxies = new WeakSet<object>();

function createMethodProxy(method: AnyFn, handler: ProxyHandler<AnyFn>): AnyFn {
  const proxy = new Proxy(method, handler);
  copyDecoratorState(method, proxy);
  methodProxies.add(proxy);
  return proxy;
}

/**
 * Excludes methods already proxied, such as a class that inherits from a patched parent.
 * Wrapping those again would create duplicate spans.
 */
function isUnwrappedMethod(method: unknown): method is AnyFn {
  return typeof method === 'function' && !methodProxies.has(method);
}

function patchInterceptor(
  target: InjectableTarget,
  intercept: AnyFn,
  seenContexts: WeakSet<MinimalNestJsExecutionContext>,
): AnyFn {
  return createMethodProxy(intercept, {
    apply: (originalIntercept, thisArg, argsIntercept) => {
      const context = argsIntercept[0] as MinimalNestJsExecutionContext | undefined;
      const next = argsIntercept[1] as CallHandler | undefined;
      const parentSpan = getActiveSpan();
      let afterSpan: Span | undefined;

      if (
        !context ||
        !next ||
        typeof next.handle !== 'function' ||
        target.name === 'SentryTracingInterceptor' // don't trace Sentry's own interceptor
      ) {
        return originalIntercept.apply(thisArg, argsIntercept);
      }

      return startSpanManual(getMiddlewareSpanOptions(target, undefined, 'interceptor'), (beforeSpan: Span) => {
        // `next.handle()` is the boundary between the "before" and "after"
        // interceptor work: end the before-span and open the after-span (once
        // per execution context), which `instrumentObservable` later closes.
        // eslint-disable-next-line @typescript-eslint/unbound-method
        next.handle = new Proxy(next.handle, {
          apply: (originalHandle, thisArgHandle, argsHandle) => {
            beforeSpan.end();
            const run = (): unknown => {
              const handleReturn = Reflect.apply(originalHandle, thisArgHandle, argsHandle);
              if (!seenContexts.has(context)) {
                seenContexts.add(context);
                afterSpan = startInactiveSpan(
                  getMiddlewareSpanOptions(target, 'Interceptors - After Route', 'interceptor'),
                );
              }
              return handleReturn;
            };
            return parentSpan ? withActiveSpan(parentSpan, run) : run();
          },
        });

        let returned: unknown;
        try {
          returned = originalIntercept.apply(thisArg, argsIntercept);
        } catch (e) {
          beforeSpan.end();
          afterSpan?.end();
          throw e;
        }

        // async interceptor: returns a Promise<Observable>
        if (isThenable(returned)) {
          return returned.then(
            (observable: unknown) => {
              if (afterSpan) {
                instrumentObservable(observable as Observable<unknown>, afterSpan);
              } else {
                // `next.handle()` was never called, so nothing ended the
                // before-span (its `handle` proxy never ran); close it here.
                beforeSpan.end();
              }
              return observable;
            },
            (e: unknown) => {
              beforeSpan.end();
              afterSpan?.end();
              throw e;
            },
          );
        }

        // Sync interceptor: `next.handle()` (if it was going to be called) has
        // already run synchronously, so `afterSpan` is settled.
        if (!afterSpan) {
          // `next.handle()` was never called (e.g. the interceptor
          // short-circuited for a cache/validation hit), so its `handle` proxy
          // never ended the before-span; close it here.
          beforeSpan.end();
          return returned;
        }

        // sync interceptor: returns an Observable
        if (typeof (returned as Observable<unknown>).subscribe === 'function') {
          instrumentObservable(returned as Observable<unknown>, afterSpan);
        }

        return returned;
      });
    },
  });
}

function wrapMiddlewareUse(target: InjectableTarget, use: AnyFn): AnyFn {
  return createMethodProxy(use, {
    apply: (originalUse, thisArgUse, argsUse) => {
      const [req, res, next] = argsUse as unknown[];
      if (!req || !res || !next || typeof next !== 'function') {
        return originalUse.apply(thisArgUse, argsUse);
      }
      const prevSpan = getActiveSpan();
      return startSpanManual(getMiddlewareSpanOptions(target), (span: Span) => {
        const nextProxy = getNextProxy(next as AnyFn, span, prevSpan);
        const rest = (argsUse as unknown[]).slice(3);
        return originalUse.apply(thisArgUse, [req, res, nextProxy, ...rest]);
      });
    },
  });
}

function wrapGuard(target: InjectableTarget, canActivate: AnyFn): AnyFn {
  return createMethodProxy(canActivate, {
    apply: (originalCanActivate, thisArg, args) => {
      if (!args[0]) {
        return originalCanActivate.apply(thisArg, args);
      }
      return startSpan(getMiddlewareSpanOptions(target, undefined, 'guard'), () =>
        originalCanActivate.apply(thisArg, args),
      );
    },
  });
}

function wrapPipe(target: InjectableTarget, transform: AnyFn): AnyFn {
  return createMethodProxy(transform, {
    apply: (originalTransform, thisArg, args) => {
      if (!args[0] || !args[1]) {
        return originalTransform.apply(thisArg, args);
      }
      return startSpan(getMiddlewareSpanOptions(target, undefined, 'pipe'), () =>
        originalTransform.apply(thisArg, args),
      );
    },
  });
}

/**
 * Patch an `@Injectable`-decorated class's prototype methods so each runtime
 * invocation opens the corresponding middleware/guard/pipe/interceptor span.
 * The runtime guards (req/res/next, context, value+metadata) avoid false
 * positives on non-middleware classes that happen to expose a same-named
 * method.
 */
export function patchInjectableTarget(
  target: InjectableTarget,
  seenContexts: WeakSet<MinimalNestJsExecutionContext>,
): void {
  const proto = target?.prototype;
  if (!proto || target.__SENTRY_INTERNAL__ || isTargetPatched(target, 'sentryPatchedInjectable')) {
    return;
  }

  if (isUnwrappedMethod(proto.use)) {
    proto.use = wrapMiddlewareUse(target, proto.use) as InjectableTarget['prototype']['use'];
  }
  if (isUnwrappedMethod(proto.canActivate)) {
    proto.canActivate = wrapGuard(target, proto.canActivate) as InjectableTarget['prototype']['canActivate'];
  }
  if (isUnwrappedMethod(proto.transform)) {
    proto.transform = wrapPipe(target, proto.transform) as InjectableTarget['prototype']['transform'];
  }
  if (isUnwrappedMethod(proto.intercept)) {
    proto.intercept = patchInterceptor(
      target,
      proto.intercept as AnyFn,
      seenContexts,
    ) as InjectableTarget['prototype']['intercept'];
  }
}

/** Retrieve class of an object that Nest resolved. Ignore if it is a plain object or a class of the SDK. */
function getClassOfInstance(instance: unknown): InjectableTarget | undefined {
  if (
    !instance ||
    typeof instance !== 'object' ||
    (instance as { __SENTRY_INTERNAL__?: boolean }).__SENTRY_INTERNAL__
  ) {
    return undefined;
  }
  const proto: ComponentPrototype | null = Object.getPrototypeOf(instance);
  const target = proto?.constructor;
  if (!proto || proto === Object.prototype || !target || target.prototype !== proto) {
    return undefined;
  }
  return target;
}

const excludeSubclasses = new WeakSet<object>();

/** Remembers the subclass that Nest generated for a middleware class that is bound with `.exclude()`. */
export function markExcludeSubclass(middleware: unknown, boundClass: unknown): void {
  if (
    typeof boundClass === 'function' &&
    boundClass !== middleware &&
    Object.getPrototypeOf(boundClass) === middleware
  ) {
    excludeSubclasses.add(boundClass);
  }
}

/** Opens a middleware span for each `use` call on the class of an object that Nest binds as a middleware. */
export function patchResolvedMiddleware(instance: unknown): void {
  let target = getClassOfInstance(instance);
  if (!target) {
    return;
  }

  // NOTE: `.exclude()` - Nest wraps the middleware in a subclass. The subclass runs on every route and only calls
  // the real middleware on routes that are not excluded. This way we patch the real class and ignore excluded routes.
  if (excludeSubclasses.has(target)) {
    target = Object.getPrototypeOf(target) as InjectableTarget;
  }

  const proto = target.prototype;
  if (isUnwrappedMethod(proto.use) && !isTargetPatched(target, 'sentryPatchedMiddleware')) {
    proto.use = wrapMiddlewareUse(target, proto.use) as InjectableTarget['prototype']['use'];
  }
}

export type EnhancerRole = 'guard' | 'pipe' | 'interceptor';

/** Opens a span for each call of the role's method on the class of an object that Nest resolved in that role. */
export function patchResolvedEnhancer(
  role: EnhancerRole,
  instance: unknown,
  seenContexts: WeakSet<MinimalNestJsExecutionContext>,
): void {
  const target = getClassOfInstance(instance);
  if (!target) {
    return;
  }
  const proto = target.prototype;

  if (role === 'guard') {
    if (isUnwrappedMethod(proto.canActivate) && !isTargetPatched(target, 'sentryPatchedGuard')) {
      proto.canActivate = wrapGuard(target, proto.canActivate) as InjectableTarget['prototype']['canActivate'];
    }
  } else if (role === 'pipe') {
    if (isUnwrappedMethod(proto.transform) && !isTargetPatched(target, 'sentryPatchedPipe')) {
      proto.transform = wrapPipe(target, proto.transform) as InjectableTarget['prototype']['transform'];
    }
  } else if (isUnwrappedMethod(proto.intercept) && !isTargetPatched(target, 'sentryPatchedInterceptor')) {
    proto.intercept = patchInterceptor(
      target,
      proto.intercept,
      seenContexts,
    ) as InjectableTarget['prototype']['intercept'];
  }
}
// `@nestjs/common`'s metadata key for the exception types that `@Catch()` names.
const FILTER_CATCH_EXCEPTIONS = '__filterCatchExceptions__';

/**
 * Whether Nest gives each exception to `filter`, because its `@Catch()` names no types.
 * Reads the types where Nest does: Nest >=11.2 first looks at the prototype, older versions only at the class.
 */
function isCatchAllFilter(filter: unknown): boolean {
  const R = Reflect as ReflectWithMetadata;
  if (!isObjectLike(filter) || typeof R.getMetadata !== 'function') {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(filter);
  const ctor: unknown = filter.constructor;
  const exceptionTypes =
    (isObjectLike(proto) ? R.getMetadata(FILTER_CATCH_EXCEPTIONS, proto) : undefined) ??
    (typeof ctor === 'function' ? R.getMetadata(FILTER_CATCH_EXCEPTIONS, ctor) : undefined);
  return Array.isArray(exceptionTypes) && exceptionTypes.length === 0;
}

// The hosts of the exceptions that the SDK reports in a catch-all filter. Nest makes a new host for each exception.
// The SDK uses the host, because it cannot mark a thrown primitive as captured.
const catchAllFilterHosts = new WeakSet<object>();

/**
 * Whether the SDK reports the exception of `host` in a catch-all filter. The default filters of Nest then skip it
 * when they get it too (`super.catch()`, or a filter that returns nothing).
 */
export function isCatchAllFilterHost(host: unknown): boolean {
  return isObjectLike(host) && catchAllFilterHosts.has(host);
}

// Partial extract of Nest's `ArgumentsHost`.
interface MinimalArgumentsHost {
  getType?: () => unknown;
  switchToHttp?: () => { getResponse?: () => { statusCode?: unknown } | undefined } | undefined;
}

function getHttpStatus(host: MinimalArgumentsHost): unknown {
  return host.getType?.() === 'http' ? host.switchToHttp?.()?.getResponse?.()?.statusCode : undefined;
}

/**
 * Patch an exception filter's prototype `catch` so each invocation opens an
 * `exception_filter` span. The runtime guard (host present) avoids false
 * positives.
 *
 * A catch-all filter (empty `@Catch()`) also reports the exception, because the default filters of Nest do not
 * get it.
 */
export function patchCatchTarget(target: CatchTarget): void {
  const proto = target?.prototype;
  if (
    !proto ||
    !isUnwrappedMethod(proto.catch) ||
    target.__SENTRY_INTERNAL__ ||
    isTargetPatched(target, 'sentryPatchedCatch')
  ) {
    return;
  }
  proto.catch = createMethodProxy(proto.catch, {
    apply: (originalCatch, thisArg, args) => {
      const [exception, host] = args as [unknown, MinimalArgumentsHost | undefined];
      if (!isObjectLike(host)) {
        return originalCatch.apply(thisArg, args);
      }
      return startSpan(getMiddlewareSpanOptions(target, undefined, 'exception_filter'), () => {
        // Only the outermost catch-all filter reports, and only an error that is not expected. For an expected one,
        // the default filters of Nest keep their report, because the filter can give them another error.
        if (!isCatchAllFilter(thisArg) || isExpectedError(exception) || catchAllFilterHosts.has(host)) {
          return originalCatch.apply(thisArg, args);
        }
        catchAllFilterHosts.add(host);
        const statusBeforeFilter = getHttpStatus(host);

        // Reports after the filter ran: the response status is then known, and an event that the filter sends for
        // the exception itself is kept, because the SDK does not send a captured exception again.
        return handleCallbackErrors(
          () => originalCatch.apply(thisArg, args),
          () => {},
          () => {
            const status = getHttpStatus(host);
            // A 4xx answer marks an expected error. A status from before the filter is the answer of the handler.
            const isAnswered4xx =
              typeof status === 'number' && status >= 400 && status < 500 && status !== statusBeforeFilter;
            // With `@SentryExceptionCaptured()`, the decorator reports the exception.
            if (isAnswered4xx || filterReportsExceptions(thisArg)) {
              return;
            }
            captureException(exception, {
              mechanism: { handled: false, type: 'auto.middleware.nestjs.exception_filter' },
            });
          },
        );
      });
    },
  }) as CatchTarget['prototype']['catch'];
}
