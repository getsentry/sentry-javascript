import { addNonEnumerableProperty, isObjectLike } from '@sentry/core';

/**
 * Determines if the exception is an expected NestJS control flow error.
 * - HttpException have getStatus and getResponse methods: https://github.com/nestjs/nest/blob/master/packages/microservices/exceptions/rpc-exception.ts
 * - RpcException have getError and initMessage methods: https://github.com/nestjs/nest/blob/master/packages/common/exceptions/http.exception.ts
 * - IntrinsicException (Nest >=11) is the class that Nest's default filters do not log, because it is part of normal operation.
 *
 * We cannot use `instanceof HttpException` here because this file is imported
 * from the main entry point (via decorators.ts), and importing @nestjs/common at that
 * point would load it before OpenTelemetry instrumentation can patch it, breaking instrumentations.
 *
 * @returns `true` if the exception is expected and should not be reported to Sentry, otherwise `false`.
 */
export function isExpectedError(exception: unknown): boolean {
  if (!isObjectLike(exception)) {
    return false;
  }

  // HttpException
  if (
    typeof exception.getStatus === 'function' &&
    typeof exception.getResponse === 'function' &&
    typeof exception.initMessage === 'function'
  ) {
    return true;
  }

  if (isWsOrRpcException(exception)) {
    return true;
  }

  return isIntrinsicException(exception);
}

let nestIntrinsicException: unknown;

/**
 * Reads Nest's `IntrinsicException` class from the namespace of `@nestjs/common`. This file cannot import it (see
 * above). The class is an export only from Nest 11 on.
 */
export function registerIntrinsicException(nestCommon: object): void {
  nestIntrinsicException = 'IntrinsicException' in nestCommon ? nestCommon.IntrinsicException : undefined;
}

function isIntrinsicException(exception: object): boolean {
  if (typeof nestIntrinsicException === 'function' && exception instanceof nestIntrinsicException) {
    return true;
  }

  // The fallback when the class is not registered (yet): compare the class name, because the class has no members to
  // look for. It does not match when a minifier renames the class.
  let proto: unknown = Object.getPrototypeOf(exception);
  while (isObjectLike(proto)) {
    // TS types this as `Function`, but an object without a prototype (e.g. `Object.create(null)`) has no ctor
    const ctor: unknown = proto.constructor;
    if (typeof ctor === 'function' && ctor.name === 'IntrinsicException') {
      return true;
    }
    proto = Object.getPrototypeOf(proto);
  }
  return false;
}

/**
 * Determines if the exception is a WsException or RpcException, which have the same shape.
 * Both have `getError()` and `initMessage()` methods.
 *
 * We use duck-typing to avoid importing from `@nestjs/websockets` or `@nestjs/microservices`.
 */
export function isWsOrRpcException(exception: unknown): boolean {
  if (!isObjectLike(exception)) {
    return false;
  }

  return typeof exception.getError === 'function' && typeof exception.initMessage === 'function';
}

const REPORTS_EXCEPTIONS = Symbol.for('sentry.nestjs.reports_exceptions');

/** Marks the `catch` method of an exception filter that reports each exception itself. */
export function markCatchReportsExceptions(catchMethod: object): void {
  addNonEnumerableProperty(catchMethod, REPORTS_EXCEPTIONS, true);
}

/**
 * Whether `filter` is the `SentryGlobalFilter` or has a `catch` method with `@SentryExceptionCaptured()`.
 *
 * When such a filter calls `super.catch()`, the exception is already reported. The SDK cannot see that on a thrown
 * primitive, because it can only mark objects as captured.
 */
export function filterReportsExceptions(filter: unknown): boolean {
  if (!isObjectLike(filter)) {
    return false;
  }
  return (
    filter.__SENTRY_INTERNAL__ === true || (typeof filter.catch === 'function' && REPORTS_EXCEPTIONS in filter.catch)
  );
}

/**
 * The subset of `reflect-metadata`'s `Reflect` augmentation that NestJS
 * relies on. Methods are optional because `reflect-metadata` may not be
 * loaded; guard each before use.
 */
export interface ReflectWithMetadata {
  getMetadataKeys?: (target: object) => unknown[];
  getMetadata?: (key: unknown, target: object) => unknown;
  defineMetadata?: (key: unknown, value: unknown, target: object) => void;
}
