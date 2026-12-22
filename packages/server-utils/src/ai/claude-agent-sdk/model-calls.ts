import type { Span } from '@sentry/core';
import { SPAN_STATUS_ERROR, startInactiveSpan, timestampInSeconds } from '@sentry/core';
import {
  ERROR_TYPE,
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT } from '@sentry/conventions/op';
import type { StreamingState } from '../anthropic-ai/streaming';
import { createStreamingState, processEvent } from '../anthropic-ai/streaming';
import { getMessagesAttributes } from '../anthropic-ai/utils';
import type { GenAiOptions } from '../core/utils';
import { endStreamSpan, getErrorStatus, setOutputMessagesAttribute } from '../core/utils';
import { CLAUDE_AGENT_SDK_ORIGIN } from './constants';
import type { ClaudeMessage, ClaudeQueryParams } from './types';

interface HistoryEntry {
  uuid?: string;
  message: unknown;
}

interface ModelCall {
  span: Span;
  state: StreamingState;
}

/** Creates a `chat` span for each model call that the main agent of a query makes. */
export function traceModelCalls(
  { prompt, options }: ClaudeQueryParams,
  { recordInputs, recordOutputs }: Required<GenAiOptions>,
) {
  let history: HistoryEntry[] = typeof prompt === 'string' ? [{ message: { role: 'user', content: prompt } }] : [];
  let summaryId: string | undefined;
  let model = options?.model;
  let conversationId: string | undefined;
  // No message says when a request starts, but it does as soon as the messages before it are there.
  let requestTime = timestampInSeconds();
  let openCall: ModelCall | undefined;

  function startCall(run: Span): ModelCall {
    const span = startInactiveSpan({
      name: model ? `chat ${model}` : 'chat',
      op: GEN_AI_CHAT,
      parentSpan: run,
      startTime: requestTime,
      attributes: {
        [SENTRY_ORIGIN]: CLAUDE_AGENT_SDK_ORIGIN,
        [GEN_AI_OPERATION_NAME]: 'chat',
        [GEN_AI_PROVIDER_NAME]: 'anthropic',
        [GEN_AI_AGENT_NAME]: options?.agent,
        [GEN_AI_REQUEST_MODEL]: model,
        [GEN_AI_CONVERSATION_ID]: conversationId,
        ...(recordInputs && getMessagesAttributes(history.map(entry => entry.message))),
      },
    });
    return { span, state: createStreamingState() };
  }

  function endCall({ span, state }: ModelCall): void {
    endStreamSpan(span, state, recordOutputs, () => {
      if (recordOutputs) {
        setOutputMessagesAttribute(span, {
          responseText: state.responseTexts.join(''),
          toolCalls: state.toolCalls.map(({ id, name, input }) => ({ id, name, arguments: input })),
          finishReason: state.finishReasons[0],
        });
      }
    });
    openCall = undefined;
    requestTime = timestampInSeconds();
  }

  function onStreamEvent(event: NonNullable<ClaudeMessage['event']>, run: Span): void {
    if (event.type === 'message_start') {
      openCall = startCall(run);
    }
    if (openCall) {
      processEvent(event, openCall.state, recordOutputs, openCall.span);
      if (event.type === 'message_stop') {
        endCall(openCall);
      }
    }
  }

  function addToHistory(...entries: HistoryEntry[]): void {
    requestTime = timestampInSeconds();
    if (recordInputs) {
      history.push(...entries);
    }
  }

  return {
    onRunStart(message: ClaudeMessage, prompts: unknown[]): void {
      model = message.model;
      conversationId = message.session_id;
      addToHistory(...prompts.map(prompt => ({ message: prompt })));
    },
    onMessage(message: ClaudeMessage, run: Span): void {
      if (message.parent_tool_use_id) {
        return;
      }

      if (message.event) {
        onStreamEvent(message.event, run);
      } else if (message.type === 'assistant' && message.error && message.error !== 'max_output_tokens') {
        // A call that reached the output limit has returned, so it already has its span.
        const failedCall = openCall ?? startCall(run);
        failedCall.span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
        failedCall.span.setAttribute(ERROR_TYPE, message.error);
        endCall(failedCall);
      } else if (message.message) {
        const { role, content } = message.message;
        addToHistory({ uuid: message.uuid, message: { role, content } });
        if (summaryId && message.uuid === summaryId) {
          // The summary comes before the messages that stayed.
          history.unshift(...history.splice(-1));
        }
      }
    },
    /** Drops the messages that Claude Code cleared or replaced with a summary, which it sends as the next message. */
    onHistoryReset({ compact_metadata: metadata }: ClaudeMessage): void {
      const { anchor_uuid: anchorId, uuids = [] } = metadata?.preserved_messages ?? {};
      history = history.filter(({ uuid }) => uuid && uuids.includes(uuid));
      summaryId = anchorId;
    },
    /** Ends the span of a model call that was still open when the run ended. */
    onRunEnd(): void {
      if (openCall) {
        openCall.span.setStatus(getErrorStatus(options?.abortController?.signal));
        endCall(openCall);
      }
    },
  };
}
