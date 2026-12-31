import type { ClaudeAgentRunOptions } from './state';

/** Recording options and span hooks get the operation and `params`. */
export type ClaudeAgentSdkOptions = ClaudeAgentRunOptions & {
  /** Turn on `includePartialMessages` for queries that leave it unset, for exact output tokens. Defaults to `true`. */
  enablePartialMessages?: boolean;
};

export { createRun, finishRun } from './run';
export type { RunState } from './state';
export { instrumentQueryParams } from './options';
export { isQuery, patchQuery } from './query';
