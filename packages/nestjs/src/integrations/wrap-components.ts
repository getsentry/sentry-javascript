import type { Span } from '@sentry/core';
import { getActiveSpan, isThenable, startInactiveSpan, startSpan, startSpanManual, withActiveSpan } from '@sentry/core';
import type { AnyFn } from './helpers';
import type { Observable } from '../observable';
import { instrumentObservable } from '../observable';
import { getMiddlewareSpanOptions, getNextProxy, isTargetPatched } from './helpers';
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

/**
 * Opens a middleware span for each `use` call on the class of an object that Nest binds as a middleware.
 * */
export function patchResolvedMiddleware(instance: unknown): void {
  if (!instance || typeof instance !== 'object') {
    return;
  }
  const proto: ComponentPrototype | null = Object.getPrototypeOf(instance);
  if (!proto || proto === Object.prototype) {
    return;
  }
  const target = proto.constructor as InjectableTarget;
  if (!target || target.prototype !== proto || target.__SENTRY_INTERNAL__ || !isUnwrappedMethod(proto.use)) {
    return;
  }
  // `exclude()` makes Nest bind a subclass whose `use` calls `super.use`. If the parent is already patched,
  // patching the subclass too would open two spans.
  const parentProto: ComponentPrototype | null = Object.getPrototypeOf(proto);
  const parentUse: unknown = parentProto?.use;
  if (typeof parentUse === 'function' && methodProxies.has(parentUse)) {
    return;
  }
  if (isTargetPatched(target, 'sentryPatchedMiddleware')) {
    return;
  }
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

export type EnhancerRole = 'guard' | 'pipe' | 'interceptor';

/** Opens a span for each call of the role's method on the class of an object that Nest resolved in that role. */
export function patchResolvedEnhancer(
  role: EnhancerRole,
  instance: unknown,
  seenContexts: WeakSet<MinimalNestJsExecutionContext>,
): void {
  if (!instance || typeof instance !== 'object') {
    return;
  }
  const proto: ComponentPrototype | null = Object.getPrototypeOf(instance);
  if (!proto || proto === Object.prototype) {
    return;
  }
  const target = proto.constructor as InjectableTarget;
  if (!target || target.prototype !== proto || target.__SENTRY_INTERNAL__) {
    return;
  }

  if (role === 'guard') {
    if (isUnwrappedMethod(proto.canActivate) && !isTargetPatched(target, 'sentryPatchedGuard')) {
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
  } else if (role === 'pipe') {
    if (isUnwrappedMethod(proto.transform) && !isTargetPatched(target, 'sentryPatchedPipe')) {
      proto.transform = createMethodProxy(proto.transform, {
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
  } else if (isUnwrappedMethod(proto.intercept) && !isTargetPatched(target, 'sentryPatchedInterceptor')) {
    proto.intercept = patchInterceptor(
      target,
      proto.intercept,
      seenContexts,
    ) as InjectableTarget['prototype']['intercept'];
  }
}

/**
 * Patch an exception filter's prototype `catch` so each invocation opens an
 * `exception_filter` span. The runtime guard (exception + host present) avoids
 * false positives.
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
      if (!exception || !host) {
        return originalCatch.apply(thisArg, args);
      }
      return startSpan(getMiddlewareSpanOptions(target, undefined, 'exception_filter'), () =>
        originalCatch.apply(thisArg, args),
      );
    },
  }) as CatchTarget['prototype']['catch'];
}
