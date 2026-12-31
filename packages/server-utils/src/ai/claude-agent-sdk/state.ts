import type { Scope, Span, SpanAttributeValue, SpanStatus } from '@sentry/core';
import { SPAN_STATUS_ERROR, startInactiveSpan } from '@sentry/core';
import {
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import type { GenAiSpanHooks } from '../core/span-hooks';
import { runGenAiSpanStart } from '../core/span-hooks';
import type { GenAiCallOptions } from '../core/utils';
import { CLAUDE_AGENT_SDK_ORIGIN } from './constants';
import type { ClaudeAgentSdkCallInfo, ClaudeAgentSdkQueryParams } from './types';

export type ClaudeAgentRunOptions = GenAiCallOptions<ClaudeAgentSdkCallInfo> & GenAiSpanHooks<ClaudeAgentSdkCallInfo>;

export const CANCELLED: SpanStatus = { code: SPAN_STATUS_ERROR, message: 'cancelled' };
export const INTERNAL_ERROR: SpanStatus = { code: SPAN_STATUS_ERROR, message: 'internal_error' };

export type Attributes = Record<string, SpanAttributeValue | undefined>;

export interface ChatState {
  span: Span;
  messageId: string;
  lastChunkAt: number;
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
  chat?: ChatState;
  endedIds: string[];
}

/** One turn: from `system/init` to `result`. The first one starts at the `query()` call, before its `init`. */
export interface TurnState {
  span: Span;
  initialized: boolean;
  ended: boolean;
}

/** The spans of one `query()` call. Messages come in as the app reads them, so every span gets an explicit parent. */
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
  finished: boolean;
  main: ContextState;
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

export function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}
