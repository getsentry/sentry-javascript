import {
  debug,
  getDefaultIsolationScope,
  getIsolationScope,
  isAlreadyCaptured,
  isError,
  isObjectLike,
  withIsolationScope,
} from '@sentry/core';
import { flushIfServerless } from '@sentry/core/server';

const capturedErrorStacks = new WeakMap<object, string>();

/**
 * Returns the stack of the error that the h3 handler threw for this h3 event, if the SDK captured that error before.
 *
 * h3 v1 wraps a thrown error before Nitro's `error` hook gets it. The wrapper has the stack of the thrown error, but
 * its `cause` is the `cause` of that error if there is one. Then the thrown error is not reachable from the wrapper.
 */
export function getCapturedHandlerErrorStack(event: object): string | undefined {
  return capturedErrorStacks.get(event);
}

/**
 * Patches the H3 event handler of Nitro.
 *
 * Uses a TypeScript generic type to ensure the returned handler type fits different versions of Nitro.
 */
export function patchEventHandler<H3EventHandler extends Function>(handler: H3EventHandler): H3EventHandler {
  return new Proxy(handler, {
    async apply(handlerTarget, handlerThisArg, handlerArgs: unknown[]) {
      const isolationScope = getIsolationScope();
      const newIsolationScope = isolationScope === getDefaultIsolationScope() ? isolationScope.clone() : isolationScope;

      debug.log(
        `Patched h3 event handler. ${
          isolationScope === newIsolationScope ? 'Using existing' : 'Created new'
        } isolation scope.`,
      );

      return withIsolationScope(newIsolationScope, async () => {
        try {
          return await handlerTarget.apply(handlerThisArg, handlerArgs);
        } catch (error) {
          const [event] = handlerArgs;
          if (isAlreadyCaptured(error) && isError(error) && error.stack && isObjectLike(event)) {
            capturedErrorStacks.set(event, error.stack);
          }

          throw error;
        } finally {
          await flushIfServerless();
        }
      });
    },
  });
}
