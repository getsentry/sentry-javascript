/* eslint-disable max-lines */
import type { Span } from '@sentry/core';
import {
  _INTERNAL_setSpanForScope,
  getActiveSpan,
  getCurrentScope,
  getDefaultCurrentScope,
  getDefaultIsolationScope,
  getIsolationScope,
  isObjectLike,
  LRUMap,
  startInactiveSpan,
  startNewTrace,
  timestampInSeconds,
  withIsolationScope,
  withScope,
} from '@sentry/core';
import {
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
} from '@sentry/conventions/attributes';
import { GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { withCleanScopes } from '../../utils/withCleanScopes';
import { runGenAiSpanEnd, runGenAiSpanStart } from '../core/span-hooks';
import { getErrorStatus, isCallerAbort, resolveGenAiCallRecording, setOutputMessagesAttribute } from '../core/utils';
import { endChat, onAssistant, onStreamEvent } from './chat';
import { DEFAULT_AGENT_NAME, MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES, SUBAGENT_TOOL_NAMES } from './constants';
import type { Attributes, ClaudeAgentRunOptions, ParkedHook, RunState, TurnState } from './state';
import {
  baseAttributes,
  CANCELLED,
  getHeldSpan,
  getStartBeforeTools,
  getToolStartTime,
  INTERNAL_ERROR,
  MAIN_CONTEXT,
  stringOrUndefined,
} from './state';
import { endSubagent, onSubagentStop, onTaskNotification, startSubagent } from './subagents';
import {
  endTool,
  getTool,
  materializeTool,
  onPermissionDenied,
  onPostToolUse,
  onPreToolUse,
  onToolResults,
  onToolUseBlocks,
  replayParkedPost,
} from './tools';
import type {
  ClaudeAgentSdkCallInfo,
  ClaudeAgentSdkHookInput,
  ClaudeAgentSdkMessage,
  ClaudeAgentSdkQueryParams,
} from './types';
import { countsFromUsage, getInputAttributes, getUsageAttributes } from './utils';

const ABORTED_TERMINAL_REASONS: ReadonlySet<unknown> = new Set(['aborted_tools', 'aborted_streaming']);

/** Opens the first turn of one `query()` call and returns the state its messages and hooks update. */
export function createRun(
  options: ClaudeAgentRunOptions,
  params: ClaudeAgentSdkQueryParams,
  now: () => number = timestampInSeconds,
): RunState {
  const turnCall: ClaudeAgentSdkCallInfo = { operation: 'invoke_agent', params };
  const { recordInputs, recordOutputs } = resolveGenAiCallRecording(options, turnCall);

  const queryOptions = params.options ?? {};
  const forked = queryOptions.forkSession === true;
  const appConversationId =
    getCurrentScope().getScopeData().conversationId || getIsolationScope().getScopeData().conversationId;

  const activeSpan = getActiveSpan();
  const getScopes = (): Omit<RunState['turnParent'], 'span'> => ({
    scope: getCurrentScope(),
    isolationScope: getIsolationScope(),
  });
  // At top level all runs would share the process's trace, so each gets its own; anywhere else it stays
  // in the caller's.
  const scopes =
    !activeSpan && getCurrentScope() === getDefaultCurrentScope()
      ? withCleanScopes(getDefaultIsolationScope().clone(), () => startNewTrace(getScopes))
      : getScopes();

  const startTime = now();
  const run: Omit<RunState, 'turn'> = {
    options,
    params,
    now,
    turnCall,
    turnRecordInputs: recordInputs,
    turnRecordOutputs: recordOutputs,
    chatCall: { operation: 'chat', params },
    agentName: stringOrUndefined(queryOptions.agent) ?? DEFAULT_AGENT_NAME,
    requestModel: stringOrUndefined(queryOptions.model),
    turnParent: { ...scopes, span: activeSpan ?? null },
    appConversationId: !!appConversationId,
    // `init` brings the real session id. Until then: a fork gets a new id, and `resume` names the one it
    // was forked from.
    conversationId:
      appConversationId ||
      (forked ? undefined : stringOrUndefined(queryOptions.resume)) ||
      stringOrUndefined(queryOptions.sessionId),
    resetPending: false,
    interrupted: false,
    unobserved: false,
    finished: false,
    main: { readyAt: startTime, endedIds: [] },
    contexts: new LRUMap(MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES),
    tools: new LRUMap(MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES),
    subagents: new LRUMap(MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES),
    tasks: new LRUMap(MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES),
    parkedHooks: [],
  };
  return Object.assign(run, { turn: startTurn(run, startTime, false) });
}

/** Called by the patched `interrupt()`, so the turn it stops ends as cancelled. */
export function markInterrupted(run: RunState): void {
  run.interrupted = true;
}

/** Ends the first turn of an unsampled run. Only failure hooks reach it. */
export function endUnobserved(run: RunState): void {
  run.unobserved = true;
  run.turn.span.end();
}

export function observeHook(run: RunState, input: ClaudeAgentSdkHookInput): void {
  if (run.finished || !isObjectLike(input)) {
    return;
  }
  const hook: ParkedHook = { input, at: run.now() };
  if (run.unobserved || !awaitsOwnTask(run, input)) {
    handleHook(run, hook);
    return;
  }
  run.parkedHooks.push(hook);
  // Agents of a workflow and teammates never get a `task_started`.
  const oldest = run.parkedHooks.length > MAX_TRACKED_CLAUDE_AGENT_SDK_ENTRIES ? run.parkedHooks.shift() : undefined;
  if (oldest) {
    handleHook(run, oldest);
  }
}

function awaitsOwnTask(run: RunState, input: ClaudeAgentSdkHookInput): boolean {
  const agentId = stringOrUndefined(input.agent_id);
  const key = agentId && run.tasks.get(agentId);
  // A subagent that ended only sends hooks again once it is resumed, with a new `task_started`.
  return !!agentId && (!key || run.subagents.get(key)?.ended === true);
}

function handleHook(run: RunState, { input, at: now }: ParkedHook): void {
  const event = input.hook_event_name;
  if (event === 'SubagentStop') {
    onSubagentStop(run, input, now);
    return;
  }
  if (event !== 'PreToolUse' && event !== 'PostToolUse' && event !== 'PostToolUseFailure') {
    return;
  }
  const toolUseId = stringOrUndefined(input.tool_use_id);
  if (!toolUseId) {
    return;
  }
  const tool = getTool(run, toolUseId);
  if (tool.ended) {
    return;
  }
  tool.name ??= stringOrUndefined(input.tool_name);
  tool.contextKey ??= run.tasks.get(stringOrUndefined(input.agent_id) ?? '') ?? MAIN_CONTEXT;
  if (run.unobserved || awaitsOwnTask(run, input)) {
    // No message that tells more about the tool will be read.
    tool.toolUseAt ??= now;
  }
  if (event === 'PreToolUse') {
    onPreToolUse(tool, input, now);
  } else {
    onPostToolUse(run, tool, input, now);
  }
}

export function observeMessage(run: RunState, message: ClaudeAgentSdkMessage): void {
  if (run.finished || !isObjectLike(message)) {
    return;
  }
  const now = run.now();
  switch (message.type) {
    case 'system':
      onSystem(run, message, now);
      break;
    case 'stream_event':
      onStreamEvent(run, message, now);
      break;
    case 'assistant': {
      const call = onAssistant(run, message, now);
      if (call) {
        onToolUseBlocks(run, call, now);
      }
      break;
    }
    case 'user':
      if (!message.isReplay) {
        onToolResults(run, message, now);
      }
      break;
    case 'result':
      onResult(run, message, now);
      break;
    case 'conversation_reset':
      // Older versions send no trigger. The others go on with a real turn, such as an approved plan.
      run.resetPending = message.trigger === undefined || message.trigger === 'clear';
      setConversationId(run, message.new_conversation_id ?? message.session_id);
      break;
  }
}

/** Ends every open span. Idempotent. `error` is a throw from the iterator. */
export function finishRun(run: RunState, error?: unknown): void {
  if (run.finished) {
    return;
  }
  run.finished = true;
  const now = run.now();
  const signal = run.params.options?.abortController?.signal;

  run.parkedHooks.splice(0).forEach(hook => handleHook(run, hook));
  for (const tool of run.tools.values()) {
    replayParkedPost(run, tool);
  }
  for (const tool of run.tools.values()) {
    if (!tool.ended && (tool.span || tool.preAt !== undefined)) {
      endTool(run, tool, CANCELLED, now);
    }
  }
  endChat(run, run.main);
  for (const context of run.contexts.values()) {
    endChat(run, context);
  }
  for (const subagent of run.subagents.values()) {
    if (!subagent.ended) {
      endSubagent(run, subagent, now, true);
    }
  }

  if (!run.turn.ended) {
    if (error !== undefined) {
      run.turn.span.setStatus(run.interrupted ? CANCELLED : getErrorStatus(signal));
    } else if (isCallerAbort(signal)) {
      run.turn.span.setStatus(CANCELLED);
    }
  }
  endTurn(run, now, error);
}

// `api_retry` needs nothing: a failed attempt yields no message, so it only lengthens the next chat's
// start window.
function onSystem(run: RunState, message: ClaudeAgentSdkMessage, now: number): void {
  switch (message.subtype) {
    case 'init':
      // Each turn's own, since `setModel()` can change it.
      run.requestModel = stringOrUndefined(message.model) ?? run.requestModel;
      onInit(run, now);
      setConversationId(run, message.session_id);
      run.main.readyAt = now;
      break;
    case 'status':
      if (message.status === 'requesting') {
        run.main.readyAt = now;
      }
      break;
    case 'task_started':
      onTaskStarted(run, message, now);
      break;
    case 'task_notification':
      onTaskNotification(run, message, now);
      break;
    case 'permission_denied':
      onPermissionDenied(run, message, now);
      break;
  }
}

function onInit(run: RunState, now: number): void {
  const { turn } = run;
  const clearing = run.resetPending;
  run.resetPending = false;
  if (!turn.ended && !turn.initialized) {
    turn.initialized = true;
    turn.span.setAttribute(GEN_AI_REQUEST_MODEL, run.requestModel);
    return;
  }
  // 0.2.x sends no `result` for a turn that started a background subagent.
  endChat(run, run.main);
  endTurn(run, now);
  // From an `interrupt()` between turns, which stopped none.
  run.interrupted = false;
  // `/clear` makes no model call and its result is empty, so it gets no turn.
  if (clearing) {
    return;
  }
  // Its tools' PreToolUse hooks are live, so they can come before the read of this `init`.
  run.turn = startTurn(run, getStartBeforeTools(run, MAIN_CONTEXT, now), true);
  if (run.queryScope) {
    _INTERNAL_setSpanForScope(run.queryScope, run.turn.span);
  }
}

function onResult(run: RunState, message: ClaudeAgentSdkMessage, now: number): void {
  endChat(run, run.main);
  run.main.readyAt = now;
  const aborted =
    run.interrupted ||
    ABORTED_TERMINAL_REASONS.has(message.terminal_reason) ||
    isCallerAbort(run.params.options?.abortController?.signal);
  // Turns queued behind an interrupted one still run.
  run.interrupted = false;
  const { turn } = run;
  if (turn.ended) {
    return;
  }

  const { span } = turn;
  if (message.is_error === true || (message.subtype && message.subtype !== 'success')) {
    span.setStatus(aborted ? CANCELLED : INTERNAL_ERROR);
  }
  if (typeof message.stop_reason === 'string') {
    span.setAttribute(GEN_AI_RESPONSE_FINISH_REASONS, JSON.stringify([message.stop_reason]));
  }
  // On a failure, `result` is Claude Code's error text, not a reply of the model.
  if (run.turnRecordOutputs && message.is_error !== true && typeof message.result === 'string') {
    setOutputMessagesAttribute(span, { responseText: message.result });
  }
  // The main agent's calls of this turn, without its subagents' calls, which their own spans count.
  span.setAttributes(getUsageAttributes(countsFromUsage(message.usage)));
  endTurn(run, now);
}

function onTaskStarted(run: RunState, message: ClaudeAgentSdkMessage, now: number): void {
  const toolUseId = message.tool_use_id;
  if (typeof toolUseId !== 'string') {
    return;
  }
  const taskId = stringOrUndefined(message.task_id);
  // A resumed subagent's task starts again with the id of the `SendMessage` call, but its messages keep the first id.
  const key = (taskId && run.tasks.get(taskId)) || toolUseId;
  let parked: ParkedHook[] = [];
  if (taskId) {
    run.tasks.set(taskId, key);
    parked = run.parkedHooks.filter(hook => hook.input.agent_id === taskId);
    run.parkedHooks = run.parkedHooks.filter(hook => hook.input.agent_id !== taskId);
  }
  const tool = run.tools.get(toolUseId);
  // Background Bash commands, Monitor watches and workflows are tasks too. SDKs before `task_type` only
  // tell them apart by the tool that started them.
  const isSubagent =
    message.task_type === undefined ? SUBAGENT_TOOL_NAMES.has(tool?.name) : message.task_type === 'local_agent';
  if (isSubagent && run.subagents.get(key)?.ended !== false) {
    if (tool && !tool.ended) {
      materializeTool(run, tool, getToolStartTime(tool, now));
    }
    const parentSpan = getHeldSpan(tool) ?? run.turn.span;
    const preInput = tool?.preInput;
    const name =
      stringOrUndefined(message.subagent_type) ??
      (isObjectLike(preInput) ? stringOrUndefined(preInput.subagent_type) : undefined);
    // `task_started` is read, so it can come after the live hooks of the `Agent` call and the subagent's tools.
    const startTime = Math.min(now, tool?.preAt ?? now, parked[0]?.at ?? now);
    startSubagent(run, key, name, parentSpan, startTime, now);
  }

  // In the order their hooks came: the subagent's tools, its stop, then its `Agent` call's Post.
  parked.forEach(hook => handleHook(run, hook));
  if (tool) {
    replayParkedPost(run, tool);
  }
}

function startTurn(run: Omit<RunState, 'turn'>, startTime: number, later: boolean): TurnState {
  const attributes: Attributes = {
    ...baseAttributes(run, 'invoke_agent'),
    [GEN_AI_AGENT_NAME]: run.agentName,
    [GEN_AI_REQUEST_MODEL]: run.requestModel,
  };
  const { scope, isolationScope, span: parentSpan } = run.turnParent;
  const span: Span = withIsolationScope(isolationScope, () =>
    withScope(scope, () =>
      startInactiveSpan({
        name: `invoke_agent ${run.agentName}`,
        op: GEN_AI_INVOKE_AGENT,
        attributes,
        startTime,
        parentSpan,
      }),
    ),
  );
  if (run.conversationId) {
    span.setAttribute(GEN_AI_CONVERSATION_ID, run.conversationId);
  }
  if (run.turnRecordInputs && span.isRecording()) {
    span.setAttributes(getInputAttributes(run.params, !later));
  }
  runGenAiSpanStart(run.options, span, run.turnCall);
  return { span, initialized: later, ended: false };
}

function endTurn(run: RunState, now: number, error?: unknown): void {
  const { turn } = run;
  if (turn.ended) {
    return;
  }
  turn.ended = true;
  runGenAiSpanEnd(run.options, turn.span, run.turnCall, error === undefined ? {} : { error });
  turn.span.end(now);
}

function setConversationId(run: RunState, sessionId: unknown): void {
  if (run.appConversationId || typeof sessionId !== 'string' || !sessionId) {
    return;
  }
  run.conversationId = sessionId;
  if (!run.turn.ended) {
    run.turn.span.setAttribute(GEN_AI_CONVERSATION_ID, sessionId);
  }
}
