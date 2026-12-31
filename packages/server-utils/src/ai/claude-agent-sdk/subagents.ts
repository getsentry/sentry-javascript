import type { Span, SpanStatus } from '@sentry/core';
import { isObjectLike } from '@sentry/core';
import { GEN_AI_AGENT_NAME } from '@sentry/conventions/attributes';
import { GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { runGenAiSpanEnd } from '../core/span-hooks';
import { setOutputMessagesAttribute } from '../core/utils';
import { chatRecordsOutputs, endChat, getContext, startChatSpan } from './chat';
import type { RunState, SubagentState, ToolState } from './state';
import {
  CANCELLED,
  getContextParent,
  INTERNAL_ERROR,
  releaseSpan,
  setEvicting,
  startSpan,
  stringOrUndefined,
} from './state';
import type {
  ClaudeAgentSdkAgentToolResponse,
  ClaudeAgentSdkCallInfo,
  ClaudeAgentSdkHookInput,
  ClaudeAgentSdkMessage,
} from './types';
import { countsFromUsage, getTextContent, getUsageAttributes } from './utils';

/** Opens the `invoke_agent` span of a subagent whose `task_started` was just read. */
export function startSubagent(
  run: RunState,
  toolUseId: string,
  name: string | undefined,
  parentSpan: Span,
  startTime: number,
  now: number,
): void {
  const call: ClaudeAgentSdkCallInfo = { operation: 'invoke_agent', params: run.params };
  const span = startSpan(run, name ? `invoke_agent ${name}` : 'invoke_agent', GEN_AI_INVOKE_AGENT, call, {
    parentSpan,
    startTime,
    attributes: { [GEN_AI_AGENT_NAME]: name },
  });
  const subagent: SubagentState = { toolUseId, span, call, named: !!name, ended: false };
  setEvicting(run.subagents, toolUseId, subagent, evicted => {
    if (!evicted.ended) {
      endSubagent(run, evicted, run.now(), true);
    }
  });
  getContext(run, toolUseId, now).readyAt = startTime;
}

export function onTaskNotification(run: RunState, message: ClaudeAgentSdkMessage, now: number): void {
  const subagent = getLiveSubagent(
    run,
    (typeof message.task_id === 'string' ? run.tasks.get(message.task_id) : undefined) ??
      stringOrUndefined(message.tool_use_id),
  );
  if (!subagent) {
    return;
  }
  subagent.notified = { status: getTaskStatus(message.status), at: now };
  // A foreground subagent's `Agent` call ends after this, with the usage of the subagent's last call.
  maybeEndSubagent(run, subagent.toolUseId, now);
}

export function onSubagentStop(run: RunState, input: ClaudeAgentSdkHookInput, now: number): void {
  const agentId = stringOrUndefined(input.agent_id);
  const subagent = getLiveSubagent(run, agentId ? run.tasks.get(agentId) : undefined);
  if (!subagent) {
    return;
  }
  subagent.stopAt = now;
  const agentType = stringOrUndefined(input.agent_type);
  if (!subagent.named && agentType) {
    subagent.span?.updateName(`invoke_agent ${agentType}`);
    subagent.span?.setAttribute(GEN_AI_AGENT_NAME, agentType);
  }
  subagent.lastAssistantMessage = stringOrUndefined(input.last_assistant_message);
  maybeEndSubagent(run, subagent.toolUseId, now);
}

/**
 * A foreground subagent's last model call never reaches the stream (unless `forwardSubagentText` is
 * set), but the `Agent` result carries its exact usage. Its timing is approximate.
 */
export function emitFinalSubagentChat(
  run: RunState,
  tool: ToolState,
  response: ClaudeAgentSdkAgentToolResponse,
  now: number,
): void {
  if (run.params.options?.forwardSubagentText === true || !isObjectLike(response.usage)) {
    return;
  }
  const subagent = run.subagents.get(tool.id);
  // A subagent cut off at its turn limit gets no SubagentStop. Its last call requested a tool, so it was streamed.
  if (subagent?.stopAt === undefined) {
    return;
  }
  const context = run.contexts.get(tool.id);
  if (context) {
    endChat(run, context);
  }
  const model = stringOrUndefined(response.resolvedModel) ?? context?.model;
  // The last call comes after every tool of the subagent, even ones whose request is not read yet.
  let startTime = context?.readyAt ?? tool.preAt ?? now;
  for (const t of run.tools.values()) {
    if (t.pendingReadyAt !== undefined && t.contextKey === tool.id) {
      startTime = Math.max(startTime, t.pendingReadyAt);
    }
  }
  const span = startChatSpan(
    run,
    model,
    getContextParent(run, tool.id),
    startTime,
    getUsageAttributes(countsFromUsage(response.usage)),
  );
  if (chatRecordsOutputs(run)) {
    const text = subagent.lastAssistantMessage ?? getTextContent(response.content);
    if (text) {
      setOutputMessagesAttribute(span, { responseText: text });
    }
  }
  runGenAiSpanEnd(run.options, span, run.chatCall, {});
  span.end(subagent.stopAt);
}

export function maybeEndSubagent(run: RunState, toolUseId: string, now: number): void {
  const subagent = run.subagents.get(toolUseId);
  const tool = run.tools.get(toolUseId);
  if (!subagent || subagent.ended || (tool && !tool.ended)) {
    return;
  }
  // SDKs that send no `task_notification` for a foreground subagent: SubagentStop is its end.
  if (subagent.notified || (subagent.stopAt !== undefined && !tool?.asyncLaunched)) {
    endSubagent(run, subagent, now);
  }
}

export function endSubagent(run: RunState, subagent: SubagentState, now: number, finishing = false): void {
  subagent.ended = true;
  subagent.lastAssistantMessage = undefined;
  const context = run.contexts.get(subagent.toolUseId);
  if (context) {
    endChat(run, context);
  }
  const { span } = subagent;
  if (!span) {
    return;
  }
  const stoppedUnseen = finishing && !subagent.notified && subagent.stopAt === undefined;
  const status = stoppedUnseen ? CANCELLED : subagent.notified?.status;
  if (status) {
    span.setStatus(status);
  }
  runGenAiSpanEnd(run.options, span, subagent.call, {});
  span.end(subagent.notified?.at ?? subagent.stopAt ?? now);
  releaseSpan(subagent);
}

function getLiveSubagent(run: RunState, toolUseId: string | undefined): SubagentState | undefined {
  const subagent = toolUseId ? run.subagents.get(toolUseId) : undefined;
  return subagent?.ended ? undefined : subagent;
}

function getTaskStatus(status: unknown): SpanStatus | undefined {
  if (status === 'failed') {
    return INTERNAL_ERROR;
  }
  return status === 'stopped' ? CANCELLED : undefined;
}
