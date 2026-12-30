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
import { getContextType, getMiddlewareSpanOptions, getNextProxy, isTargetPatched } from './helpers';
import type { CallHandler, CatchTarget, InjectableTarget, MinimalNestJsExecutionContext } from './types';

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

  // middleware
  if (isUnwrappedMethod(proto.use)) {
    proto.use = createMethodProxy(proto.use, {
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
    }) as InjectableTarget['prototype']['use'];
  }

  // guards
  if (isUnwrappedMethod(proto.canActivate)) {
    proto.canActivate = createMethodProxy(proto.canActivate, {
      apply: (originalCanActivate, thisArg, args) => {
        if (!args[0]) {
          return originalCanActivate.apply(thisArg, args);
        }
        return startSpan(getMiddlewareSpanOptions(target, undefined, 'guard'), () =>
          originalCanActivate.apply(thisArg, args),
        );
      },
    }) as InjectableTarget['prototype']['canActivate'];
  }

  // pipes
  if (isUnwrappedMethod(proto.transform)) {
    proto.transform = createMethodProxy(proto.transform, {
      apply: (originalTransform, thisArg, args) => {
        if (!args[0] || !args[1]) {
          return originalTransform.apply(thisArg, args);
        }
        return startSpan(getMiddlewareSpanOptions(target, undefined, 'pipe'), () =>
          originalTransform.apply(thisArg, args),
        );
      },
    }) as InjectableTarget['prototype']['transform'];
  }

  // interceptors
  if (isUnwrappedMethod(proto.intercept)) {
    proto.intercept = patchInterceptor(
      target,
      proto.intercept as AnyFn,
      seenContexts,
    ) as InjectableTarget['prototype']['intercept'];
  }
}

// `@nestjs/common`'s metadata key for the exception types that `@Catch()` names.
const FILTER_CATCH_EXCEPTIONS = '__filterCatchExceptions__';

// The origin of the exception filter span, as the errors spec asks.
const EXCEPTION_FILTER_MECHANISM_TYPE = 'auto.middleware.nestjs.exception_filter';

/**
 * Whether Nest gives each exception to `filter`, because its `@Catch()` names no types.
 * Reads the types where Nest does: Nest >=11.2 first looks at the prototype, older versions only at the class.
 */
function isCatchAllFilter(filter: object): boolean {
  const R = Reflect as ReflectWithMetadata;
  if (typeof R.getMetadata !== 'function') {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(filter);
  const ctor: unknown = filter.constructor;
  const exceptionTypes =
    (isObjectLike(proto) ? R.getMetadata(FILTER_CATCH_EXCEPTIONS, proto) : undefined) ??
    (typeof ctor === 'function' ? R.getMetadata(FILTER_CATCH_EXCEPTIONS, ctor) : undefined);
  return Array.isArray(exceptionTypes) && exceptionTypes.length === 0;
}

/**
 * Whether the SDK reports each exception in the `catch` method of `filter`. The default filters of Nest use this
 * to not report the exception again when such a filter calls `super.catch()`.
 */
export function catchAllFilterReportsExceptions(filter: unknown): boolean {
  return (
    isObjectLike(filter) &&
    typeof filter.catch === 'function' &&
    methodProxies.has(filter.catch) &&
    isCatchAllFilter(filter)
  );
}

// The hosts whose exception the SDK reported in a catch-all filter. The host identifies the exception, because the SDK
// cannot mark a thrown primitive as captured.
const reportedHosts = new WeakSet<object>();

/**
 * Whether the SDK reported the exception of `host` in a catch-all filter. Nest can give the exception to its default
 * filter after the catch-all filter returned (for example when a GraphQL filter returns nothing). The default filters
 * of Nest use this to not report the exception again.
 */
export function catchAllFilterReportedExceptionOf(host: unknown): boolean {
  return isObjectLike(host) && reportedHosts.has(host);
}

function getResponseStatus(host: unknown): unknown {
  if (getContextType(host) !== 'http' || !isObjectLike(host) || typeof host.switchToHttp !== 'function') {
    return undefined;
  }
  const httpHost: unknown = host.switchToHttp();
  const response: unknown =
    isObjectLike(httpHost) && typeof httpHost.getResponse === 'function' ? httpHost.getResponse() : undefined;
  return isObjectLike(response) ? response.statusCode : undefined;
}

/**
 * Whether the filter, or Nest after `super.catch()`, gave the HTTP response a 3xx or 4xx status. The exception is
 * then an expected error. A status below 300 can be the initial status of a response with no answer yet. A status
 * that the response already had before the filter ran is the answer of the handler, not of the filter.
 *
 * This reads the status when the filter returns. An answer that comes later is not seen, so the exception is then
 * reported: an event too many is better than a lost error.
 *
 * The hook on the default filter of Nest cannot use this check, because it runs before Nest sets the status. It has
 * its own check, `isAnsweredBelow500()`.
 */
function isAnswered3xxOr4xx(host: unknown, statusBeforeFilter: unknown): boolean {
  const statusCode = getResponseStatus(host);
  return typeof statusCode === 'number' && statusCode !== statusBeforeFilter && statusCode >= 300 && statusCode < 500;
}

function reportCatchAllFilterException(
  filter: unknown,
  exception: unknown,
  host: unknown,
  statusBeforeFilter: unknown,
): void {
  if (
    !isObjectLike(filter) ||
    !isObjectLike(host) ||
    !isCatchAllFilter(filter) ||
    isExpectedError(exception) ||
    // A filter that calls the `catch` of another catch-all filter gives one report, not two.
    reportedHosts.has(host) ||
    isAnswered3xxOr4xx(host, statusBeforeFilter)
  ) {
    return;
  }
  reportedHosts.add(host);
  // `@SentryExceptionCaptured()` reported the exception before the filter ran.
  if (!filterReportsExceptions(filter)) {
    captureException(exception, { mechanism: { handled: false, type: EXCEPTION_FILTER_MECHANISM_TYPE } });
  }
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
      const [exception, host] = args as unknown[];
      if (!host) {
        return originalCatch.apply(thisArg, args);
      }
      const statusBeforeFilter = getResponseStatus(host);
      // Reports after the filter. The SDK then knows the status of the response. And if the filter calls
      // `Sentry.captureException()` with the exception, that event is the one that is sent: the SDK does not send an
      // exception that is already captured.
      const run = (): unknown =>
        handleCallbackErrors(
          () => originalCatch.apply(thisArg, args),
          () => {},
          () => reportCatchAllFilterException(thisArg, exception, host, statusBeforeFilter),
        );
      // A falsy exception gets no span, but Nest still gives it to the filter.
      return exception ? startSpan(getMiddlewareSpanOptions(target, undefined, 'exception_filter'), run) : run();
    },
  }) as CatchTarget['prototype']['catch'];
}
