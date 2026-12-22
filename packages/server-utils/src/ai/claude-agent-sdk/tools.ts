import type { Span } from '@sentry/core';
import { isObjectLike, SPAN_STATUS_ERROR, startInactiveSpan, stringify } from '@sentry/core';
import {
  ERROR_TYPE,
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OPERATION_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_NAME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL } from '@sentry/conventions/op';
import { GEN_AI_TOOL_CALL_ID_ATTRIBUTE } from '../core/gen-ai-attributes';
import type { GenAiOptions } from '../core/utils';
import { getErrorStatus, setOutputMessagesAttribute } from '../core/utils';
import { CLAUDE_AGENT_SDK_ORIGIN } from './constants';
import { setSessionId, startRunSpan } from './run';
import type { ClaudeContentBlock, ClaudeMessage, ClaudeQueryParams } from './types';

/** The tool that starts a subagent. SDK versions before 0.3 call it `Task`. */
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

interface Agent {
  span: Span;
  name?: string;
}

interface ToolCall {
  span: Span;
  call: ClaudeContentBlock;
  /** Whether a subagent made the call, which can outlast the run that started the subagent. */
  isFromSubagent: boolean;
}

/**
 * Creates an `execute_tool` span for each tool call of a query, and an `invoke_agent` span for each subagent under the
 * tool call that started it.
 */
export function traceTools({ options }: ClaudeQueryParams, { recordInputs, recordOutputs }: Required<GenAiOptions>) {
  const openTools = new Map<string, ToolCall>();
  /** Keyed by the ID of the tool call that started them. */
  const openSubagents = new Map<string, Agent>();

  function startTool(call: ClaudeContentBlock, message: ClaudeMessage, agent: Agent): void {
    const { id, name, input } = call;
    if (!id || !name) {
      return;
    }
    const span = startInactiveSpan({
      name: `execute_tool ${name}`,
      op: GEN_AI_EXECUTE_TOOL,
      parentSpan: agent.span,
      attributes: {
        [SENTRY_ORIGIN]: CLAUDE_AGENT_SDK_ORIGIN,
        [GEN_AI_OPERATION_NAME]: 'execute_tool',
        [GEN_AI_TOOL_NAME]: name,
        [GEN_AI_TOOL_CALL_ID_ATTRIBUTE]: id,
        [GEN_AI_AGENT_NAME]: agent.name,
        [GEN_AI_CONVERSATION_ID]: message.session_id,
        [GEN_AI_TOOL_CALL_ARGUMENTS]: recordInputs ? stringify(input) : undefined,
      },
    });
    openTools.set(id, { span, call, isFromSubagent: !!message.parent_tool_use_id });
  }

  function endTool({ tool_use_id: id, content, is_error: isError }: ClaudeContentBlock): void {
    const span = id && openTools.get(id)?.span;
    if (!span) {
      return;
    }
    openTools.delete(id);
    if (isError) {
      span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
      span.setAttribute(ERROR_TYPE, 'tool_error');
    }
    if (recordOutputs) {
      span.setAttribute(GEN_AI_TOOL_CALL_RESULT, typeof content === 'string' ? content : stringify(content));
    }
    span.end();
  }

  function startSubagent(toolCallId: string, message: ClaudeMessage): void {
    const tool = openTools.get(toolCallId);
    if (openSubagents.has(toolCallId) || !tool?.call.name || !SUBAGENT_TOOLS.has(tool.call.name)) {
      return;
    }
    const input = isObjectLike(tool.call.input) ? tool.call.input : {};
    const name = typeof input.subagent_type === 'string' ? input.subagent_type : undefined;
    const span = startRunSpan({ prompt: input.prompt, options: { agent: name } }, recordInputs, tool.span);
    setSessionId(span, message);
    openSubagents.set(toolCallId, { span, name });
  }

  function endSubagent(toolCallId: string | undefined, status?: string | null, report?: string): void {
    const span = toolCallId && openSubagents.get(toolCallId)?.span;
    if (!span) {
      return;
    }
    openSubagents.delete(toolCallId);
    if (status === 'failed' || status === 'stopped') {
      span.setStatus({ code: SPAN_STATUS_ERROR, message: status === 'failed' ? 'internal_error' : 'cancelled' });
    } else if (recordOutputs) {
      setOutputMessagesAttribute(span, { responseText: report });
    }
    span.end();
  }

  function endUnfinished(span: Span): void {
    span.setStatus(getErrorStatus(options?.abortController?.signal));
    span.end();
  }

  return {
    onMessage(message: ClaudeMessage, run: Span | undefined): void {
      const { parent_tool_use_id: subagentId, tool_use_id: toolCallId } = message;
      if (subagentId) {
        startSubagent(subagentId, message);
      } else if (toolCallId && message.subtype === 'task_started') {
        startSubagent(toolCallId, message);
      } else if (toolCallId && message.subtype === 'task_notification') {
        endSubagent(toolCallId, message.status, message.summary);
      }

      const agent = subagentId ? openSubagents.get(subagentId) : run && { span: run, name: options?.agent };
      if (agent && subagentId && message.message?.model) {
        agent.span.setAttribute(GEN_AI_REQUEST_MODEL, message.message.model);
      }

      const content = message.message?.content;
      for (const block of Array.isArray(content) ? (content as ClaudeContentBlock[]) : []) {
        if (block.type === 'tool_use' && agent) {
          startTool(block, message, agent);
        } else if (block.type === 'tool_result') {
          // The call of a subagent that runs in the background returns as soon as the subagent has started.
          if (!message.tool_use_result?.isAsync) {
            endSubagent(block.tool_use_id, block.is_error ? 'failed' : undefined);
          }
          endTool(block);
        }
      }
    },
    /** Ends the spans of the tool calls that were still open when the run ended. */
    onRunEnd(): void {
      openTools.forEach(({ span, isFromSubagent }, id) => {
        if (!isFromSubagent) {
          openTools.delete(id);
          endUnfinished(span);
        }
      });
    },
    /** Ends the spans of everything that was still open when the query ended. */
    onQueryEnd(): void {
      openTools.forEach(({ span }) => endUnfinished(span));
      openSubagents.forEach(({ span }) => endUnfinished(span));
      openTools.clear();
      openSubagents.clear();
    },
  };
}
