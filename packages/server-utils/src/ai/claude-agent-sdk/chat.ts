import { isObjectLike } from '@sentry/core';
import {
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT } from '@sentry/conventions/op';
import { runGenAiSpanEnd } from '../core/span-hooks';
import { resolveGenAiCallRecording, setOutputMessagesAttribute } from '../core/utils';
import { SYNTHETIC_MODEL } from './constants';
import type { ChatState, ContextState, RunState } from './state';
import { CANCELLED, getStartBeforeTools, INTERNAL_ERROR, startSpan, stringOrUndefined } from './state';
import type { ClaudeAgentSdkContentBlock, ClaudeAgentSdkMessage, ClaudeAgentSdkUsage } from './types';
import { countsFromUsage, getUsageAttributes } from './utils';

const ENDED_IDS_KEPT = 8;

export interface AssistantCall {
  /** `undefined` for a late message of a chat that ended. */
  chat: ChatState | undefined;
  blocks: ClaudeAgentSdkContentBlock[];
}

export function onStreamEvent(run: RunState, message: ClaudeAgentSdkMessage, now: number): void {
  const event = message.event;
  if (!isObjectLike(event)) {
    return;
  }
  const context = run.main;
  const chat = context.chat;
  switch (event.type) {
    case 'message_start': {
      const apiMessage = event.message;
      const id = apiMessage?.id;
      if (typeof id !== 'string' || chat?.messageId === id || context.endedIds.includes(id)) {
        return;
      }
      endChat(run, context);
      // `ttft_ms` runs from the request to the first token, so this is when the request went out.
      const ttft = typeof message.ttft_ms === 'number' ? message.ttft_ms / 1000 : undefined;
      const startTime = ttft !== undefined ? Math.max(context.readyAt, now - ttft) : context.readyAt;
      openChat(run, id, apiMessage?.model, apiMessage?.usage, startTime, now);
      return;
    }
    case 'message_delta':
      if (chat) {
        chat.lastChunkAt = now;
        const output = event.usage?.output_tokens;
        if (typeof output === 'number') {
          chat.output = output;
        }
        const reasoning = event.usage?.output_tokens_details?.thinking_tokens;
        if (typeof reasoning === 'number') {
          chat.reasoning = reasoning;
        }
        if (typeof event.delta?.stop_reason === 'string') {
          chat.finishReason = event.delta.stop_reason;
        }
      }
      return;
    case 'message_stop':
      if (chat) {
        chat.lastChunkAt = now;
        endChat(run, context);
      }
      return;
    default:
      if (chat) {
        chat.lastChunkAt = now;
      }
  }
}

/**
 * Records an assistant message on its chat, and returns its content blocks for the tool calls they
 * request. `undefined` for a message that made no model call.
 */
export function onAssistant(run: RunState, message: ClaudeAgentSdkMessage, now: number): AssistantCall | undefined {
  const apiMessage = message.message;
  const id = apiMessage?.id;
  if (!apiMessage || typeof id !== 'string') {
    return undefined;
  }
  const context = run.main;
  // Claude Code's own notices made no model call.
  if (apiMessage.model === SYNTHETIC_MODEL) {
    if (message.error && context.chat && !context.chat.toolResultRead) {
      context.chat.span.setStatus(INTERNAL_ERROR);
    }
    return undefined;
  }
  if (Array.isArray(message.supersedes)) {
    endSupersededChat(run, message.supersedes);
  }

  let chat = context.chat;
  if (chat?.messageId !== id) {
    endChat(run, context);
    chat = context.endedIds.includes(id)
      ? undefined
      : openChat(run, id, apiMessage.model, apiMessage.usage, context.readyAt, now);
  }
  if (chat) {
    chat.lastChunkAt = now;
    if (typeof message.uuid === 'string') {
      chat.uuids.push(message.uuid);
    }
    if (message.error) {
      chat.span.setStatus(INTERNAL_ERROR);
    }
  }

  const blocks = Array.isArray(apiMessage.content) ? (apiMessage.content as ClaudeAgentSdkContentBlock[]) : [];
  if (chat && chatRecordsOutputs(run)) {
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        chat.texts.push(block.text);
      } else if (block?.type === 'tool_use' && typeof block.id === 'string') {
        chat.toolCalls.push({ id: block.id, name: block.name, arguments: block.input });
      }
    }
  }
  return { chat, blocks };
}

export function endChat(run: RunState, context: ContextState): void {
  const chat = context.chat;
  if (!chat) {
    return;
  }
  context.chat = undefined;
  context.endedIds.push(chat.messageId);
  if (context.endedIds.length > ENDED_IDS_KEPT) {
    context.endedIds.shift();
  }
  const { span } = chat;
  if (chat.output !== undefined) {
    span.setAttributes(getUsageAttributes({ input: chat.input, output: chat.output, reasoning: chat.reasoning }));
  }
  if (chat.finishReason) {
    span.setAttribute(GEN_AI_RESPONSE_FINISH_REASONS, JSON.stringify([chat.finishReason]));
  }
  if (chatRecordsOutputs(run)) {
    setOutputMessagesAttribute(span, { responseText: chat.texts.join(''), toolCalls: chat.toolCalls });
  }
  runGenAiSpanEnd(run.options, span, run.chatCall, {});
  span.end(chat.lastChunkAt - (chat.readLag ?? 0));
}

export function chatRecordsOutputs(run: RunState): boolean {
  run.chatRecordOutputs ??= resolveGenAiCallRecording(run.options, run.chatCall).recordOutputs;
  return run.chatRecordOutputs;
}

function openChat(
  run: RunState,
  messageId: string,
  model: string | undefined,
  usage: ClaudeAgentSdkUsage | undefined,
  startTime: number,
  now: number,
): ChatState {
  // The assistant message's `output_tokens` is a placeholder from `message_start`, so it is never used.
  const counts = { ...countsFromUsage(usage), output: undefined };
  // Read late, a call can come after the live hooks of the tools it requested.
  const start = getStartBeforeTools(run, startTime);
  const chatModel = stringOrUndefined(model);
  const span = startSpan(run, chatModel ? `chat ${chatModel}` : 'chat', GEN_AI_CHAT, run.chatCall, {
    parentSpan: run.turn.span,
    startTime: start,
    attributes: {
      [GEN_AI_REQUEST_MODEL]: chatModel,
      [GEN_AI_RESPONSE_MODEL]: chatModel,
      [GEN_AI_RESPONSE_ID]: messageId,
      ...getUsageAttributes(counts),
    },
  });
  const chat: ChatState = {
    span,
    messageId,
    lastChunkAt: now,
    input: counts.input,
    texts: [],
    toolCalls: [],
    uuids: [],
  };
  run.main.chat = chat;
  return chat;
}

// After a refusal fallback the new response replaces the messages it names. A chat that already ended
// keeps its span, since its tokens were still spent.
function endSupersededChat(run: RunState, uuids: unknown[]): void {
  const { chat } = run.main;
  if (chat?.uuids.some(uuid => uuids.includes(uuid))) {
    chat.span.setStatus(CANCELLED);
    endChat(run, run.main);
  }
}
