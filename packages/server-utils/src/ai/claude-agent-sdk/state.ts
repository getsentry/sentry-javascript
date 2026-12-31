import type { LRUMap, MaybeWeakRef, Scope, Span, SpanAttributeValue, SpanStatus } from '@sentry/core';
import { derefWeakRef, makeWeakRef, SPAN_STATUS_ERROR, startInactiveSpan } from '@sentry/core';
import {
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import type { GenAiSpanHooks } from '../core/span-hooks';
import { runGenAiSpanStart } from '../core/span-hooks';
import type { GenAiCallOptions } from '../core/utils';
import { resolveGenAiCallRecording } from '../core/utils';
import { CLAUDE_AGENT_SDK_ORIGIN, MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES } from './constants';
import type { ClaudeAgentSdkCallInfo, ClaudeAgentSdkHookInput, ClaudeAgentSdkQueryParams } from './types';

export type ClaudeAgentRunOptions = GenAiCallOptions<ClaudeAgentSdkCallInfo> & GenAiSpanHooks<ClaudeAgentSdkCallInfo>;

/** The main loop's messages have no `parent_tool_use_id`; a subagent's carry its `Agent` call's id. */
export const MAIN_CONTEXT = '';

export const CANCELLED: SpanStatus = { code: SPAN_STATUS_ERROR, message: 'cancelled' };
export const INTERNAL_ERROR: SpanStatus = { code: SPAN_STATUS_ERROR, message: 'internal_error' };
export const PERMISSION_DENIED: SpanStatus = { code: SPAN_STATUS_ERROR, message: 'permission_denied' };

export type Recording = ReturnType<typeof resolveGenAiCallRecording>;
export type Attributes = Record<string, SpanAttributeValue | undefined>;

const NOT_RECORDING: Recording = { recordInputs: false, recordOutputs: false };

export interface ChatState {
  span: Span;
  messageId: string;
  lastChunkAt: number;
  /** How late the app reads, from a tool whose live hook beat the read of its request. */
  readLag?: number;
  /** Set once a result of its tools is read, so the call itself succeeded. */
  toolResultRead?: boolean;
  input?: number;
  output?: number;
  reasoning?: number;
  finishReason?: string;
  texts: string[];
  toolCalls: Array<{ id?: string; name?: string; arguments?: unknown }>;
  /** The `uuid`s of the messages that carried this call's blocks. */
  uuids: string[];
}

export interface ContextState {
  readyAt: number;
  /** The latest Post hook of its tools. Parallel ones can be read in any order. */
  postedAt?: number;
  model?: string;
  chat?: ChatState;
  endedIds: string[];
}

/**
 * The entry of an ended span stays to drop late events and to be a parent for late children, so it holds
 * the span weakly: a strong reference would keep the span's whole turn alive for as long as the query.
 */
interface SpanHolder {
  span?: Span;
  endedSpan?: MaybeWeakRef<Span>;
}

export interface ToolState extends SpanHolder {
  id: string;
  name?: string;
  contextKey?: string;
  blockInput?: unknown;
  preInput?: unknown;
  toolUseAt?: number;
  preAt?: number;
  posted?: boolean;
  /** The Post hook's time, held until the call that requested the tool is read. */
  pendingReadyAt?: number;
  asyncLaunched?: boolean;
  call?: { info: ClaudeAgentSdkCallInfo; recording: Recording };
  /** The Post hook, held until the message that tells where the span belongs is read. */
  parkedPost?: ParkedHook;
  ended?: boolean;
}

export interface SubagentState extends SpanHolder {
  toolUseId: string;
  call: ClaudeAgentSdkCallInfo;
  named: boolean;
  stopAt?: number;
  lastAssistantMessage?: string;
  notified?: { status: SpanStatus | undefined; at: number };
  ended: boolean;
}

export interface ParkedHook {
  input: ClaudeAgentSdkHookInput;
  at: number;
}

/** One turn: from `system/init` to `result`. The first one starts at the `query()` call, before its `init`. */
export interface TurnState {
  span: Span;
  initialized: boolean;
  ended: boolean;
}

/**
 * The spans of one `query()` call. Messages come in as the app reads them, and hook inputs as Claude Code
 * sends them, so every span gets an explicit parent.
 */
export interface RunState {
  turn: TurnState;
  options: ClaudeAgentRunOptions;
  params: ClaudeAgentSdkQueryParams;
  now: () => number;
  turnCall: ClaudeAgentSdkCallInfo;
  turnRecordInputs: boolean;
  turnRecordOutputs: boolean;
  chatCall: ClaudeAgentSdkCallInfo;
  chatRecordOutputs?: boolean;
  agentName: string;
  requestModel?: string;
  /** Where later turns start, so that every turn is in the trace of the first. */
  turnParent: { scope: Scope; isolationScope: Scope; span: Span | null };
  /** The scope the `query()` call runs in, where hooks run too. Its active span is the current turn's. */
  queryScope?: Scope;
  appConversationId: boolean;
  conversationId?: string;
  /** Set by `conversation_reset`: the turn that follows is `/clear` itself, which makes no model call. */
  resetPending: boolean;
  interrupted: boolean;
  unobserved: boolean;
  finished: boolean;
  main: ContextState;
  contexts: LRUMap<string, ContextState>;
  tools: LRUMap<string, ToolState>;
  subagents: LRUMap<string, SubagentState>;
  /** Subagent `task_id` (the `agent_id` of its hooks) to the id of the `Agent` call that first started it. */
  tasks: LRUMap<string, string>;
  /** Hooks of subagents, held until their `task_started` is read. */
  parkedHooks: ParkedHook[];
}

export function baseAttributes(
  run: Pick<RunState, 'conversationId'>,
  operation: ClaudeAgentSdkCallInfo['operation'],
): Record<string, SpanAttributeValue> {
  return {
    [SENTRY_ORIGIN]: CLAUDE_AGENT_SDK_ORIGIN,
    [GEN_AI_OPERATION_NAME]: operation,
    [GEN_AI_PROVIDER_NAME]: 'anthropic',
    ...(run.conversationId ? { [GEN_AI_CONVERSATION_ID]: run.conversationId } : {}),
  };
}

export function startSpan(
  run: RunState,
  name: string,
  op: string,
  call: ClaudeAgentSdkCallInfo,
  { parentSpan, startTime, attributes }: { parentSpan: Span; startTime: number; attributes: Attributes },
): Span {
  const span = startInactiveSpan({
    name,
    op,
    parentSpan,
    startTime,
    attributes: { ...baseAttributes(run, call.operation), ...attributes },
  });
  // Again after start, so the session id wins over a scope's id from another request.
  if (run.conversationId) {
    span.setAttribute(GEN_AI_CONVERSATION_ID, run.conversationId);
  }
  runGenAiSpanStart(run.options, span, call);
  return span;
}

export function getToolCall(run: RunState, tool: ToolState): NonNullable<ToolState['call']> {
  if (!tool.call) {
    const info: ClaudeAgentSdkCallInfo = {
      operation: 'execute_tool',
      params: run.params,
      toolName: tool.name ?? 'unknown',
    };
    // An unsampled run's spans record nothing, so there is no content to stringify.
    const recording = run.unobserved ? NOT_RECORDING : resolveGenAiCallRecording(run.options, info);
    tool.call = { info, recording };
  }
  return tool.call;
}

export function getHeldSpan(holder: SpanHolder | undefined): Span | undefined {
  return holder?.span ?? derefWeakRef(holder?.endedSpan);
}

export function releaseSpan(holder: SpanHolder): void {
  holder.endedSpan = holder.span && makeWeakRef(holder.span);
  holder.span = undefined;
}

/** `startTime`, or the earliest live PreToolUse in a context whose request is not read yet. */
export function getStartBeforeTools(run: RunState, key: string, startTime: number): number {
  let start = startTime;
  for (const tool of run.tools.values()) {
    if (tool.preAt !== undefined && tool.toolUseAt === undefined && tool.contextKey === key) {
      start = Math.min(start, tool.preAt);
    }
  }
  return start;
}

export function setToolPosted(context: ContextState, at: number): void {
  context.postedAt = Math.max(context.postedAt ?? -Infinity, at);
  context.readyAt = context.postedAt;
}

/** A subagent's spans go under its `invoke_agent` span, else under the `Agent` call that started it. */
export function getContextParent(run: RunState, key: string): Span {
  if (key === MAIN_CONTEXT) {
    return run.turn.span;
  }
  return getHeldSpan(run.subagents.get(key)) ?? getHeldSpan(run.tools.get(key)) ?? run.turn.span;
}

export function getContextKey(parentToolUseId: unknown): string {
  return typeof parentToolUseId === 'string' ? parentToolUseId : MAIN_CONTEXT;
}

export function getToolStartTime(tool: ToolState, fallback: number): number {
  return tool.preAt ?? tool.toolUseAt ?? fallback;
}

export function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

// `LRUMap` evicts silently, and an evicted entry's spans still need to end.
export function setEvicting<V>(map: LRUMap<string, V>, key: string, value: V, onEvict: (evicted: V) => void): void {
  const oldest = map.size >= MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES ? map.keys()[0] : undefined;
  const evicted = oldest !== undefined ? map.remove(oldest) : undefined;
  if (evicted) {
    onEvict(evicted);
  }
  map.set(key, value);
}
