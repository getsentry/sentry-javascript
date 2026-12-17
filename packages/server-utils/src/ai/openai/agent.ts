import { GEN_AI_CONVERSATION_ID } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { getActiveSpan, spanToJSON } from '@sentry/core';

export interface OpenAIAgentRun {
  workflow: Span;
  agent: Span;
  conversationId?: string;
  session?: { sessionId?: string };
}

// A handoff changes the agent for subsequent calls, but the runner's async context stays the same.
export const agentsByRun = new WeakMap<Span, OpenAIAgentRun>();

/** Only reparent calls made directly by the runner. Keep calls inside a tool under that tool. */
export function activeOpenAIRun(): OpenAIAgentRun | undefined {
  const span = getActiveSpan();
  const run = span && agentsByRun.get(span);
  if (run && !run.conversationId && run.session) {
    // OpenAIConversationsSession creates its id on first use. Calling getSessionId() ourselves
    // would create a remote conversation just for tracing.
    const id = run.session.sessionId;
    if (typeof id === 'string' && id) {
      const explicit = spanToJSON(run.workflow).attributes[GEN_AI_CONVERSATION_ID];
      run.conversationId = typeof explicit === 'string' ? explicit : id;
      run.workflow.setAttribute(GEN_AI_CONVERSATION_ID, run.conversationId);
      run.agent.setAttribute(GEN_AI_CONVERSATION_ID, run.conversationId);
    }
  }
  return run;
}
