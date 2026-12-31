import type { Span, SpanStatus } from '@sentry/core';
import { captureException, isObjectLike, stringify, withActiveSpan } from '@sentry/core';
import { GEN_AI_TOOL_CALL_ARGUMENTS, GEN_AI_TOOL_CALL_RESULT, GEN_AI_TOOL_NAME } from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL } from '@sentry/conventions/op';
import { GEN_AI_TOOL_CALL_ID_ATTRIBUTE } from '../core/gen-ai-attributes';
import { runGenAiSpanEnd } from '../core/span-hooks';
import { isCallerAbort } from '../core/utils';
import { CLAUDE_AGENT_SDK_ORIGIN, SUBAGENT_PARENT_TOOL_NAMES, SUBAGENT_TOOL_NAMES } from './constants';
import type { AssistantCall } from './chat';
import { getContext } from './chat';
import type { Attributes, RunState, ToolState } from './state';
import {
  CANCELLED,
  getContextKey,
  getContextParent,
  getToolCall,
  getToolStartTime,
  INTERNAL_ERROR,
  MAIN_CONTEXT,
  PERMISSION_DENIED,
  releaseSpan,
  setEvicting,
  setToolPosted,
  startSpan,
  stringOrUndefined,
} from './state';
import { emitFinalSubagentChat, maybeEndSubagent } from './subagents';
import type {
  ClaudeAgentSdkAgentToolResponse,
  ClaudeAgentSdkContentBlock,
  ClaudeAgentSdkHookInput,
  ClaudeAgentSdkMessage,
} from './types';
import { getTextContent, stringifyToolResponse } from './utils';

export function getTool(run: RunState, id: string): ToolState {
  let tool = run.tools.get(id);
  if (!tool) {
    tool = { id };
    setEvicting(run.tools, id, tool, evicted => {
      if (evicted.span && !evicted.ended) {
        endTool(run, evicted, CANCELLED, run.now());
      }
    });
  }
  return tool;
}

export function onPreToolUse(tool: ToolState, input: ClaudeAgentSdkHookInput, now: number): void {
  tool.preAt ??= now;
  tool.preInput = input.tool_input;
}

export function onPostToolUse(run: RunState, tool: ToolState, input: ClaudeAgentSdkHookInput, now: number): void {
  tool.posted = true;
  // The turn only changes when its `init` is read, so the parent of a main-agent tool waits for its request.
  const awaitsRequest = tool.contextKey === MAIN_CONTEXT && tool.toolUseAt === undefined;
  // Once the run is finished, nothing more is read.
  if (!run.finished && (awaitsRequest || awaitsTaskStarted(run, tool, input))) {
    tool.parkedPost = { input, at: now };
    return;
  }
  // Live, unlike the time the app reads the tool result, so the next call's chat starts here. Until the
  // call that requested the tool is read, its chat is the next one, so this waits.
  if (tool.toolUseAt !== undefined) {
    setToolPosted(getContext(run, tool.contextKey ?? MAIN_CONTEXT, now), now);
  } else {
    tool.pendingReadyAt = now;
  }

  // `duration_ms` leaves out the wait for permission and for other hooks. A subagent starts at its call's
  // PreToolUse, so that call has to start there too.
  const duration =
    typeof input.duration_ms === 'number' && !SUBAGENT_PARENT_TOOL_NAMES.has(tool.name)
      ? input.duration_ms / 1000
      : undefined;
  const startTime =
    duration !== undefined ? Math.max(tool.preAt ?? -Infinity, now - duration) : getToolStartTime(tool, now);
  const failed = input.hook_event_name === 'PostToolUseFailure';
  const { recordInputs, recordOutputs } = getToolCall(run, tool).recording;
  const attributes: Attributes = {};
  // User hooks can rewrite the input in PreToolUse, so the input that ran is the one here.
  if (recordInputs && input.tool_input !== undefined) {
    attributes[GEN_AI_TOOL_CALL_ARGUMENTS] = stringify(input.tool_input);
  }
  if (!failed && recordOutputs && input.tool_response !== undefined) {
    attributes[GEN_AI_TOOL_CALL_RESULT] = stringifyToolResponse(input.tool_response);
  }
  materializeTool(run, tool, startTime, attributes);

  if (failed) {
    if (input.is_interrupt === true) {
      endTool(run, tool, CANCELLED, now);
    } else {
      endTool(run, tool, INTERNAL_ERROR, now, stringOrUndefined(input.error) ?? 'Tool failed');
    }
    return;
  }
  if (SUBAGENT_TOOL_NAMES.has(tool.name) && isObjectLike(input.tool_response)) {
    const response = input.tool_response as ClaudeAgentSdkAgentToolResponse;
    tool.asyncLaunched = response.status === 'async_launched';
    if (!tool.asyncLaunched) {
      emitFinalSubagentChat(run, tool, response, now);
    }
  }
  endTool(run, tool, undefined, now);
}

export function onToolUseBlocks(run: RunState, { key, context, chat, blocks }: AssistantCall, now: number): void {
  for (const block of blocks) {
    if (block?.type !== 'tool_use' || typeof block.id !== 'string') {
      continue;
    }
    const tool = getTool(run, block.id);
    tool.name ??= stringOrUndefined(block.name);
    tool.contextKey ??= key;
    tool.blockInput = block.input;
    if (chat && tool.preAt !== undefined && tool.toolUseAt === undefined) {
      chat.readLag = now - tool.preAt;
    }
    tool.toolUseAt ??= now;
    if (tool.pendingReadyAt !== undefined) {
      setToolPosted(context, tool.pendingReadyAt);
      tool.pendingReadyAt = undefined;
    }
    if (key === MAIN_CONTEXT) {
      replayParkedPost(run, tool);
    }
  }
}

export function onToolResults(run: RunState, message: ClaudeAgentSdkMessage, now: number): void {
  const content = message.message?.content;
  if (!Array.isArray(content)) {
    return;
  }
  const context = getContext(run, getContextKey(message.parent_tool_use_id), now);
  for (const block of content as ClaudeAgentSdkContentBlock[]) {
    if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') {
      continue;
    }
    const tool = run.tools.get(block.tool_use_id);
    if (context.chat) {
      context.chat.toolResultRead = true;
    }
    // A Post hook already gave the live time; a denied or unhooked tool has only this one.
    if (!tool?.posted) {
      context.readyAt = now;
    } else if (tool.pendingReadyAt !== undefined) {
      setToolPosted(context, tool.pendingReadyAt);
      tool.pendingReadyAt = undefined;
    }
    if (!tool || tool.ended) {
      continue;
    }
    if (block.is_error !== true) {
      const result = getToolCall(run, tool).recording.recordOutputs ? getTextContent(block.content) : undefined;
      if (result !== undefined) {
        materializeTool(run, tool, getToolStartTime(tool, now), { [GEN_AI_TOOL_CALL_RESULT]: result });
      }
      endTool(run, tool, undefined, now);
    } else if (run.interrupted || isCallerAbort(run.params.options?.abortController?.signal)) {
      endTool(run, tool, CANCELLED, now);
    } else if (tool.preAt !== undefined || isDisallowed(run, tool.name)) {
      // Every tool that ran gets a Post hook. A PreToolUse without one was blocked before it ran, and a
      // disallowed tool does not exist for the model.
      endTool(run, tool, PERMISSION_DENIED, now);
    } else {
      // No hook at all: Claude Code rejected the call before PreToolUse, e.g. an unknown tool or invalid input.
      endTool(run, tool, INTERNAL_ERROR, now, getTextContent(block.content) ?? 'Tool failed');
    }
  }
}

export function onPermissionDenied(run: RunState, message: ClaudeAgentSdkMessage, now: number): void {
  if (typeof message.tool_use_id !== 'string') {
    return;
  }
  const tool = getTool(run, message.tool_use_id);
  tool.name ??= stringOrUndefined(message.tool_name);
  if (!tool.ended) {
    endTool(run, tool, PERMISSION_DENIED, now);
  }
}

/** Tool spans start once their start time is known, or when a subagent needs its `Agent` span as parent. */
export function materializeTool(run: RunState, tool: ToolState, startTime: number, attributes: Attributes = {}): Span {
  if (tool.span) {
    tool.span.setAttributes(attributes);
    return tool.span;
  }
  const { info: call, recording } = getToolCall(run, tool);
  const name = call.toolName ?? 'unknown';
  const input = tool.preInput ?? tool.blockInput;
  const needsInput = recording.recordInputs && input !== undefined && !(GEN_AI_TOOL_CALL_ARGUMENTS in attributes);
  tool.span = startSpan(run, `execute_tool ${name}`, GEN_AI_EXECUTE_TOOL, call, {
    parentSpan: getContextParent(run, tool.contextKey ?? MAIN_CONTEXT),
    startTime,
    attributes: {
      [GEN_AI_TOOL_NAME]: name,
      [GEN_AI_TOOL_CALL_ID_ATTRIBUTE]: tool.id,
      ...(needsInput ? { [GEN_AI_TOOL_CALL_ARGUMENTS]: stringify(input) } : {}),
      ...attributes,
    },
  });
  return tool.span;
}

export function replayParkedPost(run: RunState, tool: ToolState): void {
  const parked = tool.parkedPost;
  if (parked) {
    tool.parkedPost = undefined;
    onPostToolUse(run, tool, parked.input, parked.at);
  }
}

export function endTool(
  run: RunState,
  tool: ToolState,
  status: SpanStatus | undefined,
  endTime: number,
  errorMessage?: string,
): void {
  const span = materializeTool(run, tool, getToolStartTime(tool, endTime));
  tool.ended = true;
  tool.blockInput = tool.preInput = tool.parkedPost = undefined;
  if (status) {
    span.setStatus(status);
  }
  const { info, recording } = getToolCall(run, tool);
  let error: Error | undefined;
  if (errorMessage !== undefined) {
    // The message is tool output, such as stderr or file contents.
    error = new Error(recording.recordOutputs ? errorMessage : `Tool ${info.toolName} failed`);
    captureToolError(span, error);
  }
  runGenAiSpanEnd(run.options, span, info, error ? { error } : {});
  span.end(endTime);
  releaseSpan(tool);
  maybeEndSubagent(run, tool.id, endTime);
}

function isDisallowed(run: RunState, toolName: string | undefined): boolean {
  const disallowed = run.params.options?.disallowedTools;
  return toolName !== undefined && Array.isArray(disallowed) && disallowed.includes(toolName);
}

/** A foreground subagent's `Agent` call ends with the subagent, which needs its `task_started` first. */
function awaitsTaskStarted(run: RunState, tool: ToolState, input: ClaudeAgentSdkHookInput): boolean {
  return (
    input.hook_event_name === 'PostToolUse' &&
    SUBAGENT_TOOL_NAMES.has(tool.name) &&
    isObjectLike(input.tool_response) &&
    (input.tool_response as ClaudeAgentSdkAgentToolResponse).status !== 'async_launched' &&
    !run.subagents.get(tool.id)
  );
}

function captureToolError(span: Span, error: Error): void {
  // Claude Code returns the failure to the model as a tool result, so nothing reaches the app's handlers.
  withActiveSpan(span, () => {
    captureException(error, { mechanism: { handled: true, type: CLAUDE_AGENT_SDK_ORIGIN } });
  });
}
