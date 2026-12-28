import { getDefaultIsolationScope, getIsolationScope, type Scope, withIsolationScope } from '@sentry/core';
import type { ExecutionContextCompat } from '../executionContext';
import { setInvocationState } from './invocationContext';

const constructionScopes = new WeakSet<Scope>();

/**
 * Runs a Durable Object constructor on a forked isolation scope.
 *
 * Async work the constructor starts, such as a `blockConcurrencyWhile` callback, runs after the RPC
 * wrappers are installed and inherits this scope, so the calls it makes to the instance's own methods
 * are not treated as incoming RPC calls. The scope is not an invocation: an instrumented handler that
 * this work calls still forks a scope of its own. No flush follows the constructor, so its telemetry is
 * sent at once and kept alive by the `waitUntil` of the Durable Object.
 */
export function withConstructionIsolationScope<T>(callback: () => T, context?: ExecutionContextCompat): T {
  if (getIsolationScope() !== getDefaultIsolationScope()) {
    return callback();
  }

  return withIsolationScope(scope => {
    constructionScopes.add(scope);
    setInvocationState(scope, { ctx: context, flushPointReached: true });
    return callback();
  });
}

/**
 * Runs `callback` on the isolation scope for the current invocation.
 *
 * An instrumented handler is either the entry point of an invocation or reentrant — reached from
 * another instrumented handler already serving the same invocation (a Durable Object method calling
 * its own `fetch`, an RPC method reaching a sibling method). Only the entry point may fork:
 *
 * - Forking at the entry point is mandatory. `setUser`/`setTag` write to the isolation scope, and a
 *   Durable Object's isolation scope outlives the invocation that touched it, so without a fork one
 *   invocation's user and tags reappear on the next invocation's events in the same isolate.
 *   Forking clones, so request data set by an enclosing wrapper is still inherited.
 * - Forking again when reentrant would be wrong. Everything below the entry point is one logical
 *   unit of work: a nested call must see what the caller set and be able to add to it, the way it
 *   would if the SDK were not wrapping it at all.
 *
 * The AsyncLocalStorage strategy hands the default isolation scope back whenever no invocation is in
 * flight, and a forked one while inside `withIsolationScope`. Reference-comparing against the default
 * and the construction scopes (see {@link withConstructionIsolationScope}) is therefore enough to tell
 * the two cases apart. The stack fallback does not fork, so it reports the default scope even inside an
 * invocation; there the fork degrades to a no-op, which the stack strategy tolerates. This matches the
 * approach used by `patchEventHandler` in Nuxt.
 */
export function withInvocationIsolationScope<T>(callback: (scope: Scope) => T, context?: ExecutionContextCompat): T {
  const isolationScope = getIsolationScope();

  const isEntryPoint = isolationScope === getDefaultIsolationScope() || constructionScopes.has(isolationScope);
  const newIsolationScope = isEntryPoint ? isolationScope.clone() : isolationScope;

  if (isEntryPoint) {
    setInvocationState(newIsolationScope, { ctx: context });
  }

  return withIsolationScope(newIsolationScope, () => callback(newIsolationScope));
}
