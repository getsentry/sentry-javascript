import { isTargetPatched } from './helpers';
import type { ComponentPrototype, InjectableTarget, MinimalNestJsExecutionContext } from './types';
import { isUnwrappedMethod, patchInterceptor, wrapGuard, wrapMiddlewareUse, wrapPipe } from './wrap-components';

/**
 * Spans for the middleware, guards, pipes and interceptors that Nest resolves, with or without `@Injectable()`.
 * Used by the orchestrion channel subscriber.
 */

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
