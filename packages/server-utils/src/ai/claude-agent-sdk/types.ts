// Structural types for `@anthropic-ai/claude-agent-sdk`. Everything is optional: the values come from
// the Claude Code process, and fields differ between SDK versions.

export interface ClaudeAgentSdkQueryOptions {
  agent?: unknown;
  model?: unknown;
  systemPrompt?: unknown;
  resume?: unknown;
  forkSession?: unknown;
  sessionId?: unknown;
  includePartialMessages?: unknown;
  abortController?: { signal?: AbortSignal };
  [key: string]: unknown;
}

export interface ClaudeAgentSdkQueryParams {
  prompt?: unknown;
  options?: ClaudeAgentSdkQueryOptions;
  [key: string]: unknown;
}

/** What the recording options and the span hooks get. */
export interface ClaudeAgentSdkCallInfo {
  operation: 'invoke_agent' | 'chat';
  /** The argument of the `query()` call, as the app passed it. */
  params: ClaudeAgentSdkQueryParams;
}

export interface ClaudeAgentSdkUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens_details?: { thinking_tokens?: number };
}

export interface ClaudeAgentSdkContentBlock {
  type?: string;
  id?: string;
  name?: string;
  input?: unknown;
  text?: string;
}

export interface ClaudeAgentSdkApiMessage {
  id?: string;
  model?: string;
  content?: unknown;
  usage?: ClaudeAgentSdkUsage;
}

/** The members of the `SDKMessage` union, flattened to the fields we read. */
export interface ClaudeAgentSdkMessage {
  type?: string;
  subtype?: string;
  uuid?: string;
  session_id?: string;
  new_conversation_id?: string;
  trigger?: string;
  parent_tool_use_id?: string | null;
  // assistant and user
  message?: ClaudeAgentSdkApiMessage;
  error?: unknown;
  supersedes?: unknown;
  isReplay?: boolean;
  // stream_event
  event?: {
    type?: string;
    message?: ClaudeAgentSdkApiMessage;
    usage?: ClaudeAgentSdkUsage;
    delta?: { stop_reason?: string | null };
  };
  ttft_ms?: number;
  // system
  model?: string;
  status?: string;
  // result
  is_error?: boolean;
  result?: unknown;
  stop_reason?: string | null;
  terminal_reason?: string;
  usage?: ClaudeAgentSdkUsage;
}
