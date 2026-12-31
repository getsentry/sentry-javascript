import type { ClaudeAgentSdkQueryParams } from './types';

/**
 * Returns the `query()` argument to call with: a copy with `includePartialMessages` turned on when
 * `enablePartialMessages` is set and the app left it unset. `hideStreamEvents` tells whether the stream
 * events must be kept from the app.
 */
export function instrumentQueryParams(
  params: ClaudeAgentSdkQueryParams,
  enablePartialMessages: boolean,
): { params: ClaudeAgentSdkQueryParams; hideStreamEvents: boolean } {
  if (!enablePartialMessages || params.options?.includePartialMessages !== undefined) {
    return { params, hideStreamEvents: false };
  }
  return {
    params: { ...params, options: { ...params.options, includePartialMessages: true } },
    hideStreamEvents: true,
  };
}
