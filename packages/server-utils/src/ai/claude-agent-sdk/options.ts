import { debug, isObjectLike } from '@sentry/core';
import { DEBUG_BUILD } from '../../debug-build';
import { CLAUDE_AGENT_SDK_HOOK_BRAND, INSTRUMENTED_HOOK_EVENTS } from './constants';
import type { ClaudeAgentSdkHookInput, ClaudeAgentSdkQueryOptions, ClaudeAgentSdkQueryParams } from './types';

type HookHandler = (input: ClaudeAgentSdkHookInput) => void;
type HookEvent = (typeof INSTRUMENTED_HOOK_EVENTS)[number];

/** Hooks that are not an object can't take our matchers, and ones that carry them already don't need them. */
export function canInstrumentHooks(hooks: unknown): boolean {
  return hooks === undefined || (isObjectLike(hooks) && !hasInstrumentedHooks(hooks));
}

function hasInstrumentedHooks(hooks: Record<string, unknown>): boolean {
  return INSTRUMENTED_HOOK_EVENTS.some(event => {
    const matchers = hooks[event];
    return (
      Array.isArray(matchers) && matchers.some(matcher => isObjectLike(matcher) && matcher[CLAUDE_AGENT_SDK_HOOK_BRAND])
    );
  });
}

/**
 * Returns a copy of `hooks` with our matcher added last to each of `events`. It has no `matcher`,
 * so it sees every tool, and no `onFailure`. An event whose value is not an array is left for the SDK to
 * reject.
 */
function mergeHooks(
  hooks: Record<string, unknown> | undefined,
  handler: HookHandler,
  events: readonly HookEvent[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...hooks };
  const matcher = { hooks: [createHookCallback(handler)], [CLAUDE_AGENT_SDK_HOOK_BRAND]: true };
  for (const event of events) {
    const existing = merged[event];
    if (existing === undefined) {
      merged[event] = [matcher];
    } else if (Array.isArray(existing)) {
      merged[event] = [...existing, matcher];
    }
  }
  return merged;
}

/**
 * Returns the `query()` argument to call with: a copy with our hooks merged in, and with
 * `includePartialMessages` turned on when `enablePartialMessages` is set and the app left it unset.
 * `hideStreamEvents` tells whether the stream events must be kept from the app. Check the hooks with
 * {@link canInstrumentHooks} first.
 */
export function instrumentQueryParams(
  params: ClaudeAgentSdkQueryParams,
  handler: HookHandler,
  enablePartialMessages: boolean,
  events: readonly HookEvent[] = INSTRUMENTED_HOOK_EVENTS,
): { params: ClaudeAgentSdkQueryParams; hideStreamEvents: boolean } {
  const options: ClaudeAgentSdkQueryOptions = params.options ?? {};
  const hooks = mergeHooks(options.hooks as Record<string, unknown> | undefined, handler, events);
  const hideStreamEvents = enablePartialMessages && options.includePartialMessages === undefined;
  return {
    params: {
      ...params,
      options: { ...options, hooks, ...(hideStreamEvents ? { includePartialMessages: true } : {}) },
    },
    hideStreamEvents,
  };
}

function createHookCallback(handler: HookHandler) {
  // Async and always `{}`: a hook that throws or returns nothing counts as failed, and an empty object
  // leaves the decision to the other hooks.
  return async (input: ClaudeAgentSdkHookInput): Promise<Record<string, never>> => {
    try {
      handler(input);
    } catch (error) {
      DEBUG_BUILD && debug.warn('[ClaudeAgentSdk] failed to handle a hook', error);
    }
    return {};
  };
}
