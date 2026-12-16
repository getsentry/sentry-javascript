import { GEN_AI_TOOL_CALL_ARGUMENTS, GEN_AI_TOOL_CALL_RESULT, GEN_AI_TOOL_NAME } from '@sentry/conventions/attributes';
import type { SpanAttributes } from '@sentry/core';
import { _INTERNAL_safeDateNow, getActiveSpan, isObjectLike, LRUMap, stringify, withActiveSpan } from '@sentry/core';
import { GEN_AI_TOOL_CALL_ID_ATTRIBUTE } from '../core/gen-ai-attributes';
import { getEveAiSdkHooks, isEveEventSpansEnabled } from '../../integrations/vercel-ai/eve-hooks';
import type { VercelAiCallInfo } from '../../integrations/vercel-ai/vercel-ai-dc-subscriber';
import { MAX_TRACKED_EVE_SPANS } from './constants';
import {
  captureToolError,
  endEveSpan,
  endEveSpanLater,
  getEveRecording,
  getEveSpan,
  isEveFunctionCall,
  runKey,
  startEveSpan,
} from './spans';
import type { EveSpan } from './spans';
import type { EveScope, EveSpanStatus } from './types';
import { getOutcomeStatus, toError } from './utils';

interface RequestedToolCall {
  toolName: string;
  scope: EveScope;
  requestedAt: number;
  contextAttributes: SpanAttributes;
}

/** What `call.requested` keeps in eve's state for `call.settled`, which can run in another process. */
export interface EveToolCallState {
  callId: string;
  toolName: string;
  scope: EveScope;
  requestedAt: number;
}

export interface EveToolCallSettled {
  outcome: string;
  reason?: string;
  output?: unknown;
  error?: unknown;
  errorCode?: string;
  /** When eve settled the call. */
  acceptedAtMs?: number;
  /** Only for a tool a channel runs directly. */
  completedAtMs?: number;
  durationMs?: number;
}

// `call.settled` usually follows the tool's end within milliseconds, so the span waits for its result. eve gives an
// instrumentation handler up to 5s per event; a promoted task can settle much later, and its span ends without the
// result.
const SETTLE_TIMEOUT_MS = 5000;
// eve cancelling the turn, or the task a tool was promoted to.
const CANCELLATION_REASONS = new Set(['turn-cancelled', 'task-cancelled']);

// Filled by `call.requested` and read where the tool runs: the same process, unless the tool waited for approval.
const requestedToolCalls = /* @__PURE__ */ new LRUMap<string, RequestedToolCall>(MAX_TRACKED_EVE_SPANS);
// Calls that got their span where they ran, so a `call.settled` after that span ended opens no second one.
const ranToolCalls = /* @__PURE__ */ new LRUMap<string, true>(MAX_TRACKED_EVE_SPANS);

function toolKey(callId: string): string {
  return `tool:${callId}`;
}

export function requestToolCall(callId: string, toolCall: RequestedToolCall): void {
  requestedToolCalls.set(callId, toolCall);
}

function startToolSpan(
  callId: string,
  toolCall: {
    toolName: string;
    scope?: EveScope;
    functionId?: unknown;
    input?: unknown;
    contextAttributes?: SpanAttributes;
  },
  startTime?: number,
): EveSpan {
  const { toolName, scope, input } = toolCall;
  const call: VercelAiCallInfo = {
    type: 'executeTool',
    event: {
      functionId: scope?.functionId ?? toolCall.functionId,
      toolCallId: callId,
      toolCall: { toolCallId: callId, toolName, input },
    },
  };
  const recording = getEveRecording(call);
  return startEveSpan(toolKey(callId), 'execute_tool', `execute_tool ${toolName}`, {
    call,
    recording,
    // The run that requested the tool has ended when the tool waited for approval.
    parentSpan: (scope && getEveSpan(runKey(scope))?.span) ?? getActiveSpan(),
    startTime,
    attributes: {
      ...toolCall.contextAttributes,
      [GEN_AI_TOOL_NAME]: toolName,
      [GEN_AI_TOOL_CALL_ID_ATTRIBUTE]: callId,
      [GEN_AI_TOOL_CALL_ARGUMENTS]: recording.recordInputs && input !== undefined ? stringify(input) : undefined,
    },
  });
}

/**
 * Run an eve tool with its `execute_tool` span active, so the spans it starts nest under it. The span takes its end
 * time and status from the tool, and its result from `call.settled`. Returns `undefined` for a tool eve does not run.
 */
export function runInEveToolSpan<T>(
  event: Record<string, unknown> & { toolCallId: string },
  execute: () => PromiseLike<T>,
): PromiseLike<T> | undefined {
  if (!isEveFunctionCall(event)) {
    return undefined;
  }
  const callId = event.toolCallId;
  const eventToolCall = isObjectLike(event.toolCall) ? event.toolCall : {};
  const requested = requestedToolCalls.remove(callId);
  ranToolCalls.set(callId, true);
  const tool = startToolSpan(callId, {
    toolName: requested?.toolName ?? (typeof eventToolCall.toolName === 'string' ? eventToolCall.toolName : 'unknown'),
    scope: requested?.scope,
    functionId: event.functionId,
    input: requested && getEveSpan(runKey(requested.scope))?.toolInputs?.get(callId),
    contextAttributes: requested?.contextAttributes,
  });
  // A second run under the same call id starts over.
  clearTimeout(tool.endTimer);
  tool.endTime = undefined;
  tool.status = undefined;
  tool.error = undefined;
  const executed = (status?: EveSpanStatus, error?: unknown): void => {
    tool.endTime = _INTERNAL_safeDateNow();
    tool.status = status;
    tool.error = error;
    endEveSpanLater(toolKey(callId), SETTLE_TIMEOUT_MS);
  };
  return withActiveSpan(tool.span, async () => {
    try {
      const result = await execute();
      executed();
      return result;
    } catch (error) {
      captureToolError(tool.span, error);
      executed(getOutcomeStatus('failed', error), error);
      throw error;
    }
  });
}

function isCancellation(event: EveToolCallSettled): boolean {
  return event.outcome === 'interrupted' && event.reason !== undefined && CANCELLATION_REASONS.has(event.reason);
}

export function settleToolCall(requested: EveToolCallState, event: EveToolCallSettled): void {
  const { callId } = requested;
  const status = isCancellation(event) ? 'cancelled' : getOutcomeStatus(event.outcome, event.error);
  const ran = ranToolCalls.remove(callId);
  // A tool eve ran outside `ai`'s `executeTool` hook, such as a workflow tool, gets its span now.
  if (
    !ran &&
    isEveEventSpansEnabled() &&
    getEveAiSdkHooks() &&
    !getEveSpan(toolKey(callId)) &&
    (event.outcome === 'completed' || event.outcome === 'failed')
  ) {
    const startTime =
      event.completedAtMs !== undefined && event.durationMs !== undefined
        ? event.completedAtMs - event.durationMs
        : requested.requestedAt;
    const toolCall = requestedToolCalls.remove(callId) ?? requested;
    startToolSpan(
      callId,
      { ...toolCall, input: getEveSpan(runKey(toolCall.scope))?.toolInputs?.get(callId) },
      startTime,
    );
  } else {
    requestedToolCalls.remove(callId);
  }

  const tool = getEveSpan(toolKey(callId));
  if (!tool) {
    return;
  }
  const error = status === 'internal_error' ? toError(event.error) : undefined;
  if (error) {
    const code = isObjectLike(event.error) && typeof event.error.code === 'string' ? event.error.code : undefined;
    captureToolError(tool.span, error, code ?? event.errorCode);
  }
  endEveSpan(toolKey(callId), {
    status,
    error,
    endTime: event.completedAtMs ?? event.acceptedAtMs,
    attributes:
      tool.recording.recordOutputs && event.output !== undefined
        ? { [GEN_AI_TOOL_CALL_RESULT]: stringify(event.output) }
        : undefined,
  });
}
