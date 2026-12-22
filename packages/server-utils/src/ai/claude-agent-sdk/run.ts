import type { Span } from '@sentry/core';
import { isObjectLike, SPAN_STATUS_ERROR, spanToJSON, startInactiveSpan, stringify } from '@sentry/core';
import {
  ERROR_TYPE,
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import type { GenAiOptions } from '../core/utils';
import { getTokenUsageAttributes, setOutputMessagesAttribute } from '../core/utils';
import { CLAUDE_AGENT_SDK_ORIGIN } from './constants';
import type { ClaudeMessage, ClaudeQueryParams } from './types';

/** Starts the `invoke_agent` span of a `query()` call, or of a subagent when `parentSpan` is set. */
export function startRunSpan({ prompt, options }: ClaudeQueryParams, recordInputs: boolean, parentSpan?: Span): Span {
  const agentName = options?.agent;

  return startInactiveSpan({
    name: agentName ? `invoke_agent ${agentName}` : 'invoke_agent',
    op: GEN_AI_INVOKE_AGENT,
    parentSpan,
    attributes: {
      [SENTRY_ORIGIN]: CLAUDE_AGENT_SDK_ORIGIN,
      [GEN_AI_OPERATION_NAME]: 'invoke_agent',
      [GEN_AI_PROVIDER_NAME]: 'anthropic',
      [GEN_AI_AGENT_NAME]: agentName,
      [GEN_AI_REQUEST_MODEL]: options?.model,
      ...(recordInputs && {
        [GEN_AI_INPUT_MESSAGES]:
          typeof prompt === 'string' ? stringify([{ role: 'user', content: prompt }]) : undefined,
        [GEN_AI_SYSTEM_INSTRUCTIONS]: getSystemInstructions(options?.systemPrompt),
      }),
    },
  });
}

/** Uses the Claude session as the conversation, unless the app chose one with `Sentry.setConversationId()`. */
export function setSessionId(span: Span, { session_id: sessionId }: ClaudeMessage): void {
  if (!spanToJSON(span).attributes[GEN_AI_CONVERSATION_ID]) {
    span.setAttribute(GEN_AI_CONVERSATION_ID, sessionId);
  }
}

/** Records a message of the run on its span. Returns `true` for the message that ends the run. */
export function recordRunMessage(span: Span, message: ClaudeMessage, { recordOutputs }: GenAiOptions): boolean {
  if (message.type === 'system' && message.subtype === 'init') {
    setSessionId(span, message);
    // The model the CLI resolved an alias or its default to.
    span.setAttribute(GEN_AI_REQUEST_MODEL, message.model);
    return false;
  }
  if (message.type !== 'result') {
    return false;
  }

  span.setAttributes(getUsageAttributes(message.usage));

  if (message.is_error || message.subtype !== 'success') {
    span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
    span.setAttribute(ERROR_TYPE, getErrorType(message));
  } else if (recordOutputs) {
    setOutputMessagesAttribute(span, { responseText: message.result });
  }
  return true;
}

function getErrorType({ subtype, terminal_reason: reason }: ClaudeMessage): string | undefined {
  if (subtype !== 'success') {
    return subtype;
  }
  // A failed model call ends the run with subtype `success`. SDK versions before 0.3 give no useful reason for it.
  return reason && reason !== 'completed' ? reason : 'api_error';
}

// Not `modelUsage`, which in a resumed session also counts the runs before this one.
function getUsageAttributes(usage: ClaudeMessage['usage'] = {}): Record<string, number> {
  const {
    input_tokens: input = 0,
    cache_creation_input_tokens: cacheWrites = 0,
    cache_read_input_tokens: cacheReads = 0,
  } = usage;
  return getTokenUsageAttributes(input + cacheWrites + cacheReads, usage.output_tokens, cacheWrites, cacheReads);
}

function getSystemInstructions(systemPrompt: unknown): string | undefined {
  // The `claude_code` preset has no text of its own here, only what the app appends to it.
  const prompt =
    isObjectLike(systemPrompt) && !Array.isArray(systemPrompt)
      ? (systemPrompt.prompt ?? systemPrompt.append)
      : systemPrompt;
  const texts = (Array.isArray(prompt) ? prompt : [prompt]).filter(text => typeof text === 'string');
  return texts.length ? stringify(texts.map(content => ({ type: 'text', content }))) : undefined;
}
