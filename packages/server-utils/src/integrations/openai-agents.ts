import {
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_OPERATION_NAME,
  GEN_AI_TOOL_NAME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import type { IntegrationFn, Span } from '@sentry/core';
import { defineIntegration, getActiveSpan, SPAN_STATUS_ERROR, startInactiveSpan } from '@sentry/core';
import { GEN_AI_TOOL_CALL_ID_ATTRIBUTE } from '../ai/core/gen-ai-attributes';
import { getGenAiSpanOp } from '../ai/core/utils';
import { activeOpenAIRun, agentsByRun, type OpenAIAgentRun } from '../ai/openai/agent';
import { openAIAgentsChannel, openAIAgentsModuleNames } from '../orchestrion/config/openai-agents';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { bindTracingChannelToSpan } from '../tracing-channel';
import * as diagnosticsChannel from '../utils/diagnosticsChannel';

type Named = { name: string };
type FunctionCall = { tool: Named; details?: { toolCall?: { callId?: string } } };
type HandoffChannelData = OrchestrionChannelContext & { _sentryRun?: OpenAIAgentRun };
type RunOptions = { conversationId?: string; session?: OpenAIAgentRun['session'] };

const _openAIAgentsIntegration = (() => ({
  name: 'OpenAIAgents',
  setup(client) {
    invokeOrchestrionInstrumentation(client, openAIAgentsModuleNames, instrumentOpenAIAgents, []);
  },
})) satisfies IntegrationFn;

function startAgentSpan(
  operation: 'invoke_workflow' | 'invoke_agent' | 'handoff' | 'execute_tool',
  name: string,
  conversationId?: string,
  parentSpan?: Span,
  attributes?: Record<string, string | undefined>,
): Span {
  return startInactiveSpan({
    name: `${operation} ${name}`,
    op: getGenAiSpanOp(operation),
    parentSpan,
    attributes: {
      [SENTRY_ORIGIN]: 'auto.ai.openai_agents',
      [GEN_AI_OPERATION_NAME]: operation,
      [GEN_AI_CONVERSATION_ID]: conversationId,
      ...attributes,
    },
  });
}

function startAgent(workflow: Span, name: string, conversationId?: string): Span {
  return startAgentSpan('invoke_agent', name, conversationId, workflow, { [GEN_AI_AGENT_NAME]: name });
}

function instrumentOpenAIAgents(): void {
  const toolConversations = new WeakMap<Span, string | undefined>();

  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(openAIAgentsChannel('run')),
    data => {
      // A resumed RunState can already be on the other side of a handoff.
      const input = data.arguments[1] as { currentAgent?: Named; _conversationId?: string } | undefined;
      const agent = input?.currentAgent ?? (data.arguments[0] as Named);
      const runner = data.self as { config?: { workflowName?: string } } | undefined;
      const options = data.arguments[2] as RunOptions | undefined;
      const session = options?.session;
      // Agent.asTool() starts a nested run without the calling agent's session.
      const parent = getActiveSpan();
      const id =
        options?.conversationId ??
        input?._conversationId ??
        (session ? session.sessionId : parent && toolConversations.get(parent));
      const conversationId = typeof id === 'string' && id ? id : undefined;
      const workflow = startAgentSpan(
        'invoke_workflow',
        runner?.config?.workflowName ?? 'Agent workflow',
        conversationId,
      );
      agentsByRun.set(workflow, {
        workflow,
        agent: startAgent(workflow, agent.name, conversationId),
        conversationId,
        session,
      });
      return workflow;
    },
    {
      deferSpanEnd: ({ data, end }) => {
        // StreamedRunResult is returned before the runner finishes its tools and model calls.
        const completed = (data.result as { completed?: Promise<void> } | undefined)?.completed;
        if (!completed) {
          return false;
        }
        void completed.then(
          () => end(),
          error => end(error),
        );
        return true;
      },
      beforeSpanEnd: (run, data) => {
        const agent = agentsByRun.get(run)?.agent;
        if ('error' in data) {
          agent?.setStatus({ code: SPAN_STATUS_ERROR });
        }
        agent?.end();
        agentsByRun.delete(run);
      },
    },
  );

  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<HandoffChannelData>(openAIAgentsChannel('handoff')),
    data => {
      const run = activeOpenAIRun();
      if (!run) {
        return undefined;
      }
      data._sentryRun = run;
      const from = (data.arguments[0] as Named).name;
      return startAgentSpan('handoff', `from ${from}`, run.conversationId, run.agent, { [GEN_AI_AGENT_NAME]: from });
    },
    {
      beforeSpanEnd: (span, data) => {
        const run = data._sentryRun;
        const next = (data.result as { nextStep?: { newAgent?: Named } } | undefined)?.nextStep?.newAgent;
        if (!run || !next) {
          span.setStatus({ code: SPAN_STATUS_ERROR });
          return;
        }
        span.updateName(`handoff ${(data.arguments[0] as Named).name} → ${next.name}`);
        run.agent.end();
        run.agent = startAgent(run.workflow, next.name, run.conversationId);
      },
    },
  );

  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(openAIAgentsChannel('tool')),
    data => {
      const run = activeOpenAIRun();
      if (!run) {
        return undefined;
      }
      const { tool, details } = data.arguments[0] as FunctionCall;
      const span = startAgentSpan('execute_tool', tool.name, run.conversationId, run.agent, {
        [GEN_AI_TOOL_NAME]: tool.name,
        [GEN_AI_TOOL_CALL_ID_ATTRIBUTE]: details?.toolCall?.callId,
      });
      toolConversations.set(span, run.conversationId);
      return span;
    },
  );

  // By default the SDK converts thrown tool errors into ordinary results for the next turn.
  diagnosticsChannel.tracingChannel(openAIAgentsChannel('failure')).start.subscribe(() => {
    const span = getActiveSpan();
    if (span && toolConversations.has(span)) {
      span.setStatus({ code: SPAN_STATUS_ERROR });
    }
  });
}

/**
 * Traces runs, handoffs and function tools in the OpenAI Agents SDK (`@openai/agents-core` >=0.14.3 <0.24.0).
 * Use with `openAIIntegration` to see which agent made each OpenAI request.
 * Pass a conversation ID or a session with a readable `sessionId` to group runs.
 * An explicit `Sentry.setConversationId()` takes precedence.
 */
export const openAIAgentsIntegration = /* @__PURE__ */ defineIntegration(_openAIAgentsIntegration);
