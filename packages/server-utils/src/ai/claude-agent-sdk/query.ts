import { fill, isObjectLike } from '@sentry/core';
import { safeChannelCallback } from '../../tracing-channel';
import { finishRun, markInterrupted, observeMessage } from './run';
import type { RunState } from './state';
import type { ClaudeAgentSdkMessage } from './types';

type AnyFunction = (...args: unknown[]) => unknown;
type QueryLike = Record<string | symbol, unknown> & {
  next: (...args: [] | [unknown]) => Promise<IteratorResult<unknown>>;
  [Symbol.asyncIterator]: () => AsyncIterator<unknown>;
};

export function isQuery(value: unknown): value is QueryLike {
  return (
    isObjectLike(value) &&
    typeof value.next === 'function' &&
    typeof (value as Partial<QueryLike>)[Symbol.asyncIterator] === 'function'
  );
}

/**
 * Patches the `Query` in place, so the app keeps the object and every control method, and returns
 * nothing. `[Symbol.asyncIterator]()` hands out the SDK's internal message generator rather than the
 * `Query`, and `next()` reads that same generator, so both are pointed at one observer of it.
 * `return()`, `throw()`, `close()` and `[Symbol.asyncDispose]()` end the run before they run.
 */
export function patchQuery(query: QueryLike, run: RunState, hideStreamEvents: boolean): void {
  const originalIterator = query[Symbol.asyncIterator];
  let source: AsyncIterator<unknown> | undefined;
  const getSource = (): AsyncIterator<unknown> => (source ??= originalIterator.call(query));
  const finish = (error?: unknown): void => {
    safeChannelCallback(() => finishRun(run, error));
  };

  const read = async (args: [] | [unknown]): Promise<IteratorResult<unknown>> => {
    try {
      for (;;) {
        const result = await getSource().next(...args);
        if (result.done) {
          finish();
          return result;
        }
        safeChannelCallback(() => observeMessage(run, result.value as ClaudeAgentSdkMessage));
        if (!(hideStreamEvents && isPartialMessage(result.value))) {
          return result;
        }
      }
    } catch (error) {
      finish(error);
      throw error;
    }
  };
  let lastRead: Promise<unknown> = Promise.resolve();

  const observer: AsyncIterableIterator<unknown> = {
    next(...args: [] | [unknown]): Promise<IteratorResult<unknown>> {
      // One at a time: a read that skips a hidden message reads again, which would let a later one overtake it.
      const result = lastRead.then(() => read(args));
      lastRead = result.catch(() => undefined);
      return result;
    },
    async return(value?: unknown): Promise<IteratorResult<unknown>> {
      finish();
      const result = await getSource().return?.(value);
      return result ?? { done: true, value: undefined };
    },
    async throw(error?: unknown): Promise<IteratorResult<unknown>> {
      finish(error);
      const iterator = getSource();
      if (iterator.throw) {
        return iterator.throw(error);
      }
      throw error;
    },
    [Symbol.asyncIterator]() {
      return observer;
    },
  };

  query[Symbol.asyncIterator] = () => observer;
  query.next = (...args) => observer.next(...args);
  // Not in the ES2020 typings, and absent on runtimes that predate it.
  const asyncDispose = (Symbol as { asyncDispose?: symbol }).asyncDispose;
  const endingMethods = ['return', 'throw', 'close', asyncDispose].filter(
    (method): method is string | symbol => method !== undefined,
  );
  for (const method of endingMethods) {
    fill(
      query,
      method,
      (original: AnyFunction) =>
        function (this: unknown, ...args: unknown[]): unknown {
          finish(method === 'throw' ? args[0] : undefined);
          return original.apply(this, args);
        },
    );
  }
  fill(
    query,
    'interrupt',
    (original: AnyFunction) =>
      function (this: unknown, ...args: unknown[]): unknown {
        safeChannelCallback(() => markInterrupted(run));
        return original.apply(this, args);
      },
  );
}

// We turned partial messages on to read the output tokens, so the app never asked for these. They also
// bring a `requesting` status before each model call.
function isPartialMessage(message: unknown): boolean {
  return (
    isObjectLike(message) &&
    (message.type === 'stream_event' ||
      (message.type === 'system' && message.subtype === 'status' && message.status === 'requesting'))
  );
}
