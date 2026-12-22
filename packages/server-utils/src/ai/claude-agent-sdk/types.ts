/** Structural types for the parts of `@anthropic-ai/claude-agent-sdk` that we read. */

export interface ClaudeQueryParams {
  prompt?: unknown;
  options?: ClaudeQueryOptions;
}

export interface ClaudeQueryOptions {
  abortController?: AbortController;
  /** The name of the agent that runs the main thread. */
  agent?: string;
  env?: Record<string, string | undefined>;
  model?: string;
  /** The path of a settings file, or settings. */
  settings?: string | { env?: Record<string, string | undefined> };
  systemPrompt?: unknown;
}

export interface ClaudeMessage {
  type?: string;
  subtype?: string;
  session_id?: string;
  /** On `assistant` and `user` messages, in the format of the Anthropic API. */
  message?: { role?: string; content?: unknown };
  /** On `system` messages with subtype `init`. */
  model?: string;
  /** On `result` messages. */
  is_error?: boolean;
  result?: string;
  terminal_reason?: string;
  /** On `result` messages: the model calls of this run, without those of its subagents. */
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
}
