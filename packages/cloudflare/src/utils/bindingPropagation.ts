import { matchesTracePropagationTargets, type TracePropagationTargets } from '@sentry/core';
import type { CloudflareOptions } from '../client';

const PROPAGATE_TO_NONE = () => false;

/**
 * Builds the per-binding predicate that decides whether a binding takes part in trace propagation.
 */
export function createBindingPropagationResolver(
  bindings: TracePropagationTargets | undefined,
): (bindingName: string) => boolean {
  if (!bindings?.length) {
    return PROPAGATE_TO_NONE;
  }

  // Strings must match a binding name exactly, without this, an entry of `DB` would also enable
  // propagation for a binding named `MY_DB`. Regular expressions still give pattern matching.
  return (bindingName: string) => matchesTracePropagationTargets(bindingName, bindings, true);
}

/**
 * Builds the per-binding predicate that decides whether a binding takes part in RPC trace
 * propagation.
 *
 * Callers only. Receivers continue an incoming trace whenever one arrives, so they have nothing to
 * match against.
 */
export function createRpcPropagationResolver(options: CloudflareOptions | undefined): (bindingName: string) => boolean {
  return createBindingPropagationResolver(options?.rpcTracePropagationBindings);
}

/**
 * Builds the per-export predicate that decides whether RPC calls through `ctx.exports.<name>` carry
 * trace context: the export names of the Vite plugin, and the names in `rpcTracePropagationBindings`.
 */
export function createExportRpcPropagationResolver(
  options: CloudflareOptions | undefined,
): (exportName: string) => boolean {
  const instrumentedExports = options?._rpcTracePropagationExports;
  const isInUserList = createRpcPropagationResolver(options);

  if (!instrumentedExports?.length) {
    return isInUserList;
  }

  return (exportName: string) => instrumentedExports.includes(exportName) || isInUserList(exportName);
}
