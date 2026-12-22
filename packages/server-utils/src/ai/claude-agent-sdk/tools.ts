import type { Span } from '@sentry/core';
import { SPAN_STATUS_ERROR, startInactiveSpan, stringify } from '@sentry/core';
import {
  ERROR_TYPE,
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OPERATION_NAME,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_NAME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL } from '@sentry/conventions/op';
import { GEN_AI_TOOL_CALL_ID_ATTRIBUTE } from '../core/gen-ai-attributes';
import type { GenAiOptions } from '../core/utils';
import { getErrorStatus } from '../core/utils';
import { CLAUDE_AGENT_SDK_ORIGIN } from './constants';
import type { ClaudeContentBlock, ClaudeMessage, ClaudeQueryParams } from './types';

/** Creates an `execute_tool` span for each tool call that the main agent of a query makes. */
export function traceTools({ options }: ClaudeQueryParams, { recordInputs, recordOutputs }: Required<GenAiOptions>) {
  const openTools = new Map<string, Span>();

  function startTool({ id, name, input }: ClaudeContentBlock, sessionId: string | undefined, run: Span): void {
    if (!id || !name) {
      return;
    }
    openTools.set(
      id,
      startInactiveSpan({
        name: `execute_tool ${name}`,
        op: GEN_AI_EXECUTE_TOOL,
        parentSpan: run,
        attributes: {
          [SENTRY_ORIGIN]: CLAUDE_AGENT_SDK_ORIGIN,
          [GEN_AI_OPERATION_NAME]: 'execute_tool',
          [GEN_AI_TOOL_NAME]: name,
          [GEN_AI_TOOL_CALL_ID_ATTRIBUTE]: id,
          [GEN_AI_AGENT_NAME]: options?.agent,
          [GEN_AI_CONVERSATION_ID]: sessionId,
          [GEN_AI_TOOL_CALL_ARGUMENTS]: recordInputs ? stringify(input) : undefined,
        },
      }),
    );
  }

  function endTool({ tool_use_id: id, content, is_error: isError }: ClaudeContentBlock): void {
    const span = id && openTools.get(id);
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

  return {
    onMessage(message: ClaudeMessage, run: Span): void {
      const content = message.message?.content;
      if (message.parent_tool_use_id || !Array.isArray(content)) {
        return;
      }
      for (const block of content as ClaudeContentBlock[]) {
        if (block.type === 'tool_use') {
          startTool(block, message.session_id, run);
        } else if (block.type === 'tool_result') {
          endTool(block);
        }
      }
    },
    /** Ends the spans of the tool calls that were still open when the run ended. */
    onRunEnd(): void {
      openTools.forEach(span => {
        span.setStatus(getErrorStatus(options?.abortController?.signal));
        span.end();
      });
      openTools.clear();
    },
  };
}
