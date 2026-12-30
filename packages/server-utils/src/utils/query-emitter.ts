import type { Scope } from '@sentry/core';
import { bindScopeToEmitter, isObjectLike } from '@sentry/core';

interface QueryEmitter {
  on: (event: string, listener: (arg?: unknown) => void) => unknown;
}

/** Whether a driver's query call returned an emitter, which the caller reads the result from. */
export function isQueryEmitter(value: unknown): value is QueryEmitter {
  return isObjectLike(value) && typeof value.on === 'function';
}

/**
 * Ends the span of a streamed query on the emitter's `'end'` or `'error'` event. Returns `false` when the result
 * is not an emitter, which leaves ending the span to the caller.
 *
 * `callerScope` is replayed onto the emitter. The driver emits from its socket handler, so without it, spans that
 * the caller's listeners start would get a new trace.
 */
export function endSpanOnQueryEmitter(
  result: unknown,
  callerScope: Scope | undefined,
  end: (error?: unknown) => void,
  onEnd?: (endResult: unknown) => void,
): boolean {
  if (!isQueryEmitter(result)) {
    return false;
  }

  if (callerScope) {
    bindScopeToEmitter(result, callerScope);
  }

  result.on('error', error => end(error));
  result.on('end', endResult => {
    onEnd?.(endResult);
    end();
  });

  return true;
}
