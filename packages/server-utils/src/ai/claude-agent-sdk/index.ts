import type { ClaudeAgentRunOptions } from './state';

/** Recording options and span hooks get the operation, the tool name of `execute_tool` spans, and `params`. */
export type ClaudeAgentSdkOptions = ClaudeAgentRunOptions & {
  /** Turn on `includePartialMessages` for queries that leave it unset, for exact output tokens. Defaults to `true`. */
  enablePartialMessages?: boolean;
};

export { createRun, endUnobserved, finishRun, observeHook } from './run';
export type { RunState } from './state';
export { canInstrumentHooks, instrumentQueryParams } from './options';
export { isQuery, patchQuery } from './query';
