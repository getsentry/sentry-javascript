// Structural types for `@anthropic-ai/claude-agent-sdk`. Everything is optional: the values come from
// the Claude Code process, and fields differ between SDK versions.

export interface ClaudeAgentSdkQueryOptions {
  agent?: unknown;
  model?: unknown;
  systemPrompt?: unknown;
  resume?: unknown;
  forkSession?: unknown;
  disallowedTools?: unknown;
  sessionId?: unknown;
  hooks?: unknown;
  includePartialMessages?: unknown;
  forwardSubagentText?: unknown;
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
  operation: 'invoke_agent' | 'chat' | 'execute_tool';
  /** The argument of the `query()` call, as the app passed it. */
  params: ClaudeAgentSdkQueryParams;
  /** The tool of an `execute_tool` span. */
  toolName?: string;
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
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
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
  task_id?: string;
  task_type?: string;
  tool_use_id?: string;
  tool_name?: string;
  subagent_type?: string;
  // result
  is_error?: boolean;
  result?: unknown;
  stop_reason?: string | null;
  terminal_reason?: string;
  usage?: ClaudeAgentSdkUsage;
}

/** The hook inputs of the events we merge, flattened to the fields we read. */
export interface ClaudeAgentSdkHookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: unknown;
  tool_response?: unknown;
  tool_use_id?: string;
  agent_id?: string;
  agent_type?: string;
  error?: string;
  is_interrupt?: boolean;
  duration_ms?: number;
  last_assistant_message?: string;
}

/** The `tool_response` of an `Agent` tool call. */
export interface ClaudeAgentSdkAgentToolResponse {
  status?: string;
  resolvedModel?: string;
  content?: unknown;
  usage?: ClaudeAgentSdkUsage;
}
