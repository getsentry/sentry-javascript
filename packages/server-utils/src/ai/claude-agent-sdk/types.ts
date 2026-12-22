import type { AnthropicAiStreamingEvent } from '../anthropic-ai/types';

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
  includePartialMessages?: boolean;
  model?: string;
  /** The path of a settings file, or settings. */
  settings?: string | { env?: Record<string, string | undefined> };
  systemPrompt?: unknown;
}

export interface ClaudeMessage {
  type?: string;
  subtype?: string;
  uuid?: string;
  session_id?: string;
  /** Set on the messages of a subagent: the tool call that started it. */
  parent_tool_use_id?: string | null;
  /** On `stream_event` messages. */
  event?: AnthropicAiStreamingEvent;
  /** On `assistant` and `user` messages, in the format of the Anthropic API. */
  message?: { role?: string; content?: unknown; model?: string };
  /** On the `assistant` message that stands in for a failed model call. */
  error?: string;
  /** On `user` messages with a tool result: what the tool returned. */
  tool_use_result?: { isAsync?: boolean };
  /** On `system` messages with a subtype that starts with `task_`: the tool call that started the task. */
  tool_use_id?: string;
  /** On `system` messages with subtype `status` or `task_notification`. */
  status?: string | null;
  /** On `system` messages with subtype `compact_boundary`: the messages that stay, after the summary (the anchor). */
  compact_metadata?: { preserved_messages?: { anchor_uuid?: string; uuids?: string[] } };
  /** On `system` messages with subtype `task_notification`: the report of a subagent. */
  summary?: string;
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

/** The parts of a `tool_use` or `tool_result` content block of the Anthropic API. */
export interface ClaudeContentBlock {
  type?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}
