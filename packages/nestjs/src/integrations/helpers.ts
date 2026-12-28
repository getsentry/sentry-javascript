import {
  CODE_FUNCTION_NAME,
  MESSAGING_DESTINATION_NAME,
  MESSAGING_OPERATION_TYPE,
  MESSAGING_SYSTEM,
  SENTRY_DESCRIPTION,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { FUNCTION, MIDDLEWARE, QUEUE_PROCESS } from '@sentry/conventions/op';
import type { Span } from '@sentry/core';
import {
  addNonEnumerableProperty,
  getClient,
  hasSpanStreamingEnabled,
  isObjectLike,
  withActiveSpan,
} from '@sentry/core';
import type { ReflectWithMetadata } from '../helpers';
import type { CatchTarget, InjectableTarget, NextFunction } from './types';

/** A function of unknown signature, matching the methods/handlers we wrap. */
export type AnyFn = (this: unknown, ...args: unknown[]) => unknown;

/**
 * Marks a function as already wrapped so repeated subscriptions/decoration
 * don't double-wrap it.
 */
const SENTRY_WRAPPED = Symbol.for('sentry.nestjs.wrapped');

/** Whether `fn` has already been wrapped by this integration. */
export function isWrapped(fn: AnyFn): boolean {
  return !!(fn as AnyFn & Record<symbol, unknown>)[SENTRY_WRAPPED];
}

/** Mark `fn` as wrapped (see {@link isWrapped}). */
export function markWrapped(fn: AnyFn): void {
  (fn as AnyFn & Record<symbol, unknown>)[SENTRY_WRAPPED] = true;
}

// `@nestjs/schedule`'s metadata key for the `@Cron()` options.
const SCHEDULE_CRON_OPTIONS = 'SCHEDULE_CRON_OPTIONS';
const SENTRY_CRON_METADATA = 'sentry:nestjs:sentry_cron';

/** The options `@Cron()` stored as metadata on `fn`, if any. */
export function getCronOptions(fn: object): object | undefined {
  const R = Reflect as ReflectWithMetadata;
  const options = typeof R.getMetadata === 'function' ? R.getMetadata(SCHEDULE_CRON_OPTIONS, fn) : undefined;
  return isObjectLike(options) ? options : undefined;
}

/**
 * Marks a method that `@SentryCron()` monitors, and the options of its `@Cron()` if it already has one, so
 * `@Cron()` monitoring skips it. Decorators between it and a `@Cron()` above copy the metadata outward.
 */
export function markSentryCronMethod(fn: object): void {
  const R = Reflect as ReflectWithMetadata;
  if (typeof R.defineMetadata !== 'function') {
    return;
  }
  R.defineMetadata(SENTRY_CRON_METADATA, true, fn);
  const cronOptions = getCronOptions(fn);
  if (cronOptions) {
    R.defineMetadata(SENTRY_CRON_METADATA, true, cronOptions);
  }
}

/** Whether `fn` or its `@Cron()` options are marked by {@link markSentryCronMethod}. */
export function isSentryCronMethod(fn: object): boolean {
  const R = Reflect as ReflectWithMetadata;
  if (typeof R.getMetadata !== 'function') {
    return false;
  }
  const cronOptions = getCronOptions(fn);
  return (
    R.getMetadata(SENTRY_CRON_METADATA, fn) === true ||
    (!!cronOptions && R.getMetadata(SENTRY_CRON_METADATA, cronOptions) === true)
  );
}

const NEST_SCHEDULE_VERSIONS = new WeakMap<object, string>();

/** Remembers the `@nestjs/schedule` version whose `@Cron()` stored the options on `method`. */
export function setNestScheduleVersion(method: unknown, version: string | undefined): void {
  if (typeof method !== 'function' || !version) {
    return;
  }
  const cronOptions = getCronOptions(method);
  if (cronOptions) {
    NEST_SCHEDULE_VERSIONS.set(cronOptions, version);
  }
}

/** The `@nestjs/schedule` version that stored these `@Cron()` options, if the SDK saw the decorator run. */
export function getNestScheduleVersion(cronOptions: object): string | undefined {
  return NEST_SCHEDULE_VERSIONS.get(cronOptions);
}

/**
 * Copy NestJS reflect-metadata from one object onto another so decorators
 * (param decorators, guards, `@EventPattern`, ...) that read it keep working
 * No-op when `reflect-metadata` isn't loaded.
 */
function copyReflectMetadata(from: object, to: object): void {
  const R = Reflect as ReflectWithMetadata;
  if (
    typeof R.getMetadataKeys !== 'function' ||
    typeof R.getMetadata !== 'function' ||
    typeof R.defineMetadata !== 'function'
  ) {
    return;
  }
  for (const key of R.getMetadataKeys(from)) {
    R.defineMetadata(key, R.getMetadata(key, from), to);
  }
}

// Set on every function by the language, or our own marker, which must only be on functions we instrumented.
const UNCOPIED_FUNCTION_KEYS = new Set<string | symbol>([
  'length',
  'name',
  'prototype',
  'arguments',
  'caller',
  SENTRY_WRAPPED,
]);

/**
 * Carry over what decorators left on `from` to the function that replaces it: reflect-metadata and own
 * properties, including symbol keys.
 */
export function copyDecoratorState(from: object, to: object): void {
  copyReflectMetadata(from, to);
  for (const key of Reflect.ownKeys(from)) {
    const propDescriptor = Object.getOwnPropertyDescriptor(from, key);
    if (propDescriptor && !UNCOPIED_FUNCTION_KEYS.has(key)) {
      Object.defineProperty(to, key, propDescriptor);
    }
  }
}

/**
 * Mark a target class as patched (for the given pass) so it's instrumented
 * only once, and to stay idempotent across repeated subscriptions/decoration.
 *
 * NOTE: Due to inheritance, we cannot read target directly otherwise we can receive the value from the parent.
 */
export function isTargetPatched(target: object, flag: 'sentryPatchedInjectable' | 'sentryPatchedCatch'): boolean {
  if (Object.prototype.hasOwnProperty.call(target, flag)) {
    return true;
  }
  addNonEnumerableProperty(target, flag, true);
  return false;
}

/**
 * Whether Nest answers `exception` with the status of the exception, and that status is below 500.
 *
 * This asks the filter, because an error with a `statusCode` can still get a 500 response (e.g. an `AxiosError`).
 */
export function isAnsweredBelow500(filter: unknown, exception: unknown): boolean {
  return (
    isObjectLike(filter) &&
    typeof filter.isHttpError === 'function' &&
    !!filter.isHttpError(exception) &&
    isObjectLike(exception) &&
    Number(exception.statusCode) < 500
  );
}

/** Origin for the app-creation / request-context / request-handler HTTP spans. */
export const HTTP_ORIGIN = 'auto.http.nestjs';

/** Origin for middleware/guard/pipe/interceptor/exception_filter spans. */
function middlewareOrigin(componentType?: string): string {
  const base = 'auto.middleware.nestjs';
  return componentType ? `${base}.${componentType}` : base;
}

/**
 * Returns span options for nest middleware spans.
 * name = provided name or class name.
 */
export function getMiddlewareSpanOptions(
  target: InjectableTarget | CatchTarget | { name?: string },
  name: string | undefined = undefined,
  componentType: string | undefined = undefined,
): { name: string; attributes: Record<string, string> } {
  return {
    name: name ?? target.name ?? 'unknown',
    attributes: {
      [SENTRY_OP]: MIDDLEWARE,
      [SENTRY_ORIGIN]: middlewareOrigin(componentType),
    },
  };
}

/**
 * Returns span options for nest event spans.
 */
export function getEventSpanOptions(event: string): {
  name: string;
  attributes: Record<string, string>;
  forceTransaction: boolean;
} {
  const client = getClient();
  const isStreamed = !!client && hasSpanStreamingEnabled(client);
  const description = `event ${event}`;

  return {
    // With span streaming, a `function` span is named after what it wraps. An `@OnEvent` handler is
    // identified by the event it listens to, so that doubles as its `code.function.name`.
    name: isStreamed ? event : description,
    attributes: {
      [SENTRY_OP]: FUNCTION,
      [CODE_FUNCTION_NAME]: event,
      [SENTRY_ORIGIN]: 'auto.event.nestjs',
      // Relay infers a `function` span's description from `code.function.name` alone, which drops the prefix.
      ...(isStreamed && { [SENTRY_DESCRIPTION]: description }),
    },
    // oxlint-disable-next-line typescript/no-deprecated
    forceTransaction: true,
  };
}

const PROCESS_OPERATION = 'process';

/**
 * Returns span options for nest bullmq process spans. `queueName` is undefined when the `@Processor`
 * decorator has no queue name.
 */
export function getBullMQProcessSpanOptions(queueName: string | undefined): {
  name: string;
  attributes: Record<string, string | undefined>;
} {
  const client = getClient();
  const isStreamed = !!client && hasSpanStreamingEnabled(client);

  // Only the word order differs between lifecycles (to keep the old naming pattern).
  const name = queueName
    ? isStreamed
      ? `${PROCESS_OPERATION} ${queueName}`
      : `${queueName} ${PROCESS_OPERATION}`
    : PROCESS_OPERATION;

  return {
    name,
    attributes: {
      [SENTRY_OP]: QUEUE_PROCESS,
      [SENTRY_ORIGIN]: 'auto.queue.nestjs.bullmq',
      [MESSAGING_SYSTEM]: 'bullmq',
      [MESSAGING_OPERATION_TYPE]: PROCESS_OPERATION,
      [MESSAGING_DESTINATION_NAME]: queueName,
    },
  };
}

/**
 * Proxies the next() call in a nestjs middleware to end the span when called
 */
export function getNextProxy(next: NextFunction, span: Span, prevSpan: undefined | Span): NextFunction {
  return new Proxy(next, {
    apply: (originalNext, thisArgNext, argsNext) => {
      span.end();

      if (prevSpan) {
        return withActiveSpan(prevSpan, () => {
          return Reflect.apply(originalNext, thisArgNext, argsNext);
        });
      } else {
        return Reflect.apply(originalNext, thisArgNext, argsNext);
      }
    },
  });
}
